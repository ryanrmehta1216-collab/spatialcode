import * as assert from 'assert';
import * as path from 'path';
import { AstParser } from '../ast-parser';

// Tests compile to out/test/, so the repository root (which contains
// dist/wasm with the grammar WASM files) is two levels up.
const ROOT = path.resolve(__dirname, '..', '..');

suite('AstParser narration', function () {
  // Loading the tree-sitter WASM grammars on first use takes a moment
  // (well past mocha's 2s default on slow CI runners). Raise the timeout
  // for the whole suite via the suite context — the classic mocha pattern
  // (suite.timeout() exists at runtime but isn't in the @types/mocha
  // SuiteFunction declaration).
  this.timeout(60000);

  let parser: AstParser;

  suiteSetup(() => {
    parser = new AstParser(ROOT);
  });

  suite('describeAtCursor', () => {
    test('speaks value-aware variable declarations', async () => {
      const code = `const data = fetch(url);\nfunction greet(name) {\n  return 'hi ' + name;\n}\n`;
      const result = await parser.describeAtCursor(code, 0, 6, 'javascript');
      assert.ok(result.success);
      assert.ok(result.lineSpeech.includes('Declares data'), result.lineSpeech);
      assert.ok(
        result.lineSpeech.includes('result of calling'),
        result.lineSpeech
      );
    });

    test('lineSpeech explains assignments and returns', async () => {
      const code = `let count = 5;\nfunction greet(name) {\n  return 'hi ' + name;\n}\n`;
      const assign = await parser.describeAtCursor(code, 0, 3, 'javascript');
      assert.ok(assign.lineSpeech.includes('Declares count'), assign.lineSpeech);
      const ret = await parser.describeAtCursor(code, 2, 3, 'javascript');
      assert.ok(ret.lineSpeech.includes('Returns'), ret.lineSpeech);
    });

    test('nodeId is stable for the same statement', async () => {
      const code = `const data = fetch(url);\n`;
      const a = await parser.describeAtCursor(code, 0, 2, 'javascript');
      const b = await parser.describeAtCursor(code, 0, 2, 'javascript');
      assert.ok(a.nodeId.length > 0);
      assert.strictEqual(a.nodeId, b.nodeId);
    });

    test('reports construct stack details for GPS narration', async () => {
      const code = `function greet(name) {\n  if (name) {\n    return 'hi';\n  }\n}\n`;
      const result = await parser.describeAtCursor(code, 2, 4, 'javascript');
      assert.ok(result.success);
      const families = result.constructStack.map((c) => c.family);
      assert.ok(families.includes('function'));
      const fn = result.constructStack.find((c) => c.family === 'function');
      assert.ok(fn && fn.detail.includes('takes 1 parameter'), fn?.detail);
    });

    test('fails gracefully for unsupported languages', async () => {
      const result = await parser.describeAtCursor('x = 1', 0, 0, 'plaintext');
      assert.ok(!result.success);
      assert.strictEqual(result.language, 'unknown');
    });
  });

  suite('paraphraseLine', () => {
    test('prefixes the line number and paraphrases the statement', async () => {
      const out = await parser.paraphraseLine('const x = 5;', 0, 'javascript');
      assert.ok(out.startsWith('Line 1:'), out);
      assert.ok(out.includes('Declares x'), out);
    });

    test('reports blank lines', async () => {
      const out = await parser.paraphraseLine('   ', 4, 'javascript');
      assert.strictEqual(out, 'Line 5: blank');
    });

    test('falls back to a lexical paraphrase for raw text', async () => {
      const out = await parser.paraphraseLine('return answer * 2;', 0, 'javascript');
      assert.ok(out.startsWith('Line 1:'), out);
      assert.ok(out.toLowerCase().includes('return'), out);
    });
  });

  suite('getOutline', () => {
    test('lists definitions with names, lines and spoken detail', async () => {
      const code = `function greet(name) {\n  return 'hi ' + name;\n}\nclass User {\n  login() {}\n  logout() {}\n}\n`;
      const outline = await parser.getOutline(code, 'javascript');
      assert.ok(outline.success);
      const names = outline.entries.map((e) => e.name);
      assert.ok(names.includes('greet'), names.join(', '));
      assert.ok(names.includes('User'), names.join(', '));
      const greet = outline.entries.find((e) => e.name === 'greet');
      assert.ok(greet);
      assert.ok(greet.detail && greet.detail.includes('takes 1 parameter'), greet.detail);
      assert.strictEqual(greet.line, 1);
    });

    test('summary sentence counts the definitions', async () => {
      const code = `function a() {}\nfunction b() {}\nclass C {}\n`;
      const outline = await parser.getOutline(code, 'javascript');
      assert.ok(outline.success);
      assert.ok(outline.speechText.includes('3'), outline.speechText);
    });
  });

  suite('extractImports', () => {
    test('returns imported module names', async () => {
      const code = `import * as vscode from 'vscode';\nimport * as fs from 'fs';\n`;
      const imports = await parser.extractImports(code, 'typescript');
      assert.ok(imports.includes('vscode'), imports.join(', '));
      assert.ok(imports.includes('fs'), imports.join(', '));
    });

    test('returns an empty list when there are no imports', async () => {
      const imports = await parser.extractImports('const x = 1;', 'javascript');
      assert.strictEqual(imports.length, 0);
    });
  });

  suite('tree cache & incremental parsing (parseCount regression)', () => {
    const URI = 'file:///cache-regression.js';

    test('unchanged version reuses the cached tree (no re-parse)', async () => {
      const code = 'const a = 1;\n';
      const ctx = { uri: URI, version: 1 };
      const first = await parser.describeAtCursor(code, 0, 0, 'javascript', ctx);
      assert.ok(first.success);
      const countAfterFirst = parser.parseCount;

      const second = await parser.describeAtCursor(code, 0, 0, 'javascript', ctx);
      assert.ok(second.success);
      assert.strictEqual(
        parser.parseCount,
        countAfterFirst,
        'same version must reuse the cached tree'
      );
    });

    test('single edit takes the incremental path (one parse, not two)', async () => {
      const v1 = 'const a = 1;\n';
      const v2 = 'const a = 12;\n'; // one edit: "1" → "12"
      await parser.describeAtCursor(v1, 0, 0, 'javascript', { uri: URI, version: 1 });
      const before = parser.parseCount;

      const result = await parser.describeAtCursor(v2, 0, 0, 'javascript', {
        uri: URI,
        version: 2,
        edits: [
          {
            startIndex: 10, // byte offset of '1' in 'const a = 1;'
            oldEndIndex: 11,
            newEndIndex: 12,
            startPosition: { row: 0, column: 10 },
            oldEndPosition: { row: 0, column: 11 },
            newEndPosition: { row: 0, column: 12 },
          },
        ],
      });
      assert.ok(result.success);
      assert.strictEqual(
        parser.parseCount,
        before + 1,
        'single edit must re-parse incrementally (1 parse, not a full 2nd)'
      );
      // The incremental tree must reflect the edited text.
      assert.ok(result.lineText.includes('12'), result.lineText);
    });

    test('multiple accumulated edits fall back to a full re-parse', async () => {
      const v1 = 'const a = 1;\n';
      const v3 = 'const a = 12;\nconst b = 3;\n'; // two edits since version 1
      await parser.describeAtCursor(v1, 0, 0, 'javascript', { uri: URI, version: 1 });
      const before = parser.parseCount;

      const result = await parser.describeAtCursor(v3, 0, 0, 'javascript', {
        uri: URI,
        version: 3,
        // Two edits: the engine cannot prove one contiguous change, so it
        // must NOT try an incremental edit — correctness wins over speed.
        edits: [
          {
            startIndex: 10,
            oldEndIndex: 11,
            newEndIndex: 12,
            startPosition: { row: 0, column: 10 },
            oldEndPosition: { row: 0, column: 11 },
            newEndPosition: { row: 0, column: 12 },
          },
          {
            startIndex: 13,
            oldEndIndex: 13,
            newEndIndex: 12,
            startPosition: { row: 1, column: 0 },
            oldEndPosition: { row: 1, column: 0 },
            newEndPosition: { row: 1, column: 12 },
          },
        ],
      });
      assert.ok(result.success);
      assert.strictEqual(
        parser.parseCount,
        before + 1,
        'two edits must fall back to exactly one full re-parse'
      );
    });

    test('invalidateDoc forces a fresh parse on the next request', async () => {
      const code = 'const a = 1;\n';
      const ctx = { uri: URI, version: 1 };
      await parser.describeAtCursor(code, 0, 0, 'javascript', ctx);
      const before = parser.parseCount;

      parser.invalidateDoc(URI);
      const result = await parser.describeAtCursor(code, 0, 0, 'javascript', ctx);
      assert.ok(result.success);
      assert.strictEqual(
        parser.parseCount,
        before + 1,
        'invalidated cache must re-parse'
      );
    });

    test('non-ASCII text falls back to a full parse (byte-column safety)', async () => {
      const code = 'const café = 1;\n'; // é is multi-byte in UTF-8
      const result = await parser.describeAtCursor(code, 0, 4, 'javascript');
      // Must not throw and must resolve the statement (safety > speed).
      assert.ok(result.success);
      assert.ok(result.lineSpeech.includes('café'), result.lineSpeech);
    });
  });
});
