import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { AstParser } from '../ast-parser';
import { buildNarration } from '../host-utils';
import type { ConstructInfo } from '../types';

/**
 * Scripted task walkthrough — the workflow-level half of the automated
 * evaluation suite (see EVALUATION.md). Unlike the standalone robustness
 * harness, this drives the REAL extension inside a real VS Code instance:
 *
 *   - activates the extension,
 *   - opens a fixture file,
 *   - executes the core spoken commands the way a user would,
 *   - asserts observable effects (commands resolve, jump moves the cursor),
 *   - writes reports/e2e-walkthrough.json containing per-task results AND
 *     a narration trace: for a scripted cursor path, exactly what the
 *     engine would speak at every step (GPS enter/leave + statement
 *     narration), so a reviewer can read what a user would have heard.
 *
 * Honest limits: speech itself goes to the hidden webview and cannot be
 * asserted here; this verifies the command layer and produces the trace.
 * It is a trace-based evaluation, not a human study.
 */

const ROOT = path.resolve(__dirname, '..', '..');
const EXTENSION_ID = 'spatialcode.spatial-code';
const REPORTS_DIR = path.join(ROOT, 'reports');
const FIXTURE = path.join(ROOT, 'test-fixtures', 'typescript.ts');

interface TaskResult {
  task: string;
  command: string;
  passed: boolean;
  detail: string;
}

interface TraceEntry {
  line: number;
  depth: number;
  narration: string;
}

interface WalkthroughReport {
  generatedAt: string;
  extensionId: string;
  fixture: string;
  tasks: TaskResult[];
  taskPassRate: number;
  narrationTrace: TraceEntry[];
  notes: string[];
}

suite('Evaluation walkthrough (scripted tasks in real VS Code)', function () {
  this.timeout(120000);

  let editor: vscode.TextEditor;
  let report: WalkthroughReport;

  suiteSetup(async () => {
    fs.mkdirSync(REPORTS_DIR, { recursive: true });
    // Activate the real extension.
    const ext = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(ext, `extension ${EXTENSION_ID} must be loadable in the test host`);
    await ext.activate();
    // Open the fixture.
    const doc = await vscode.workspace.openTextDocument(
      vscode.Uri.file(FIXTURE)
    );
    editor = await vscode.window.showTextDocument(doc, {
      preview: false,
      preserveFocus: false,
    });
  });

  test('core spoken commands run end-to-end and jump moves the cursor', async () => {
    const tasks: TaskResult[] = [];
    const notes: string[] = [];

    const runTask = async (
      task: string,
      command: string,
      check?: () => void
    ): Promise<void> => {
      try {
        await vscode.commands.executeCommand(command);
        if (check) await check();
        tasks.push({ task, command, passed: true, detail: 'resolved' });
      } catch (error) {
        tasks.push({
          task,
          command,
          passed: false,
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    };

    await runTask('Speak the current line', 'spatial-code.speakLine');
    await runTask('Speak the enclosing function', 'spatial-code.speakFunction');
    await runTask('Speak the file outline', 'spatial-code.speakOutline');
    await runTask('Where am I', 'spatial-code.whereAmI');
    await runTask('Read the current function aloud', 'spatial-code.readFunction');
    await runTask('Tour the whole file', 'spatial-code.tourFile');
    await runTask('Tour the codebase', 'spatial-code.tourCodebase');
    await runTask('Hear the file map', 'spatial-code.hearMap');
    await runTask('Read the file aloud', 'spatial-code.readFile');

    // Jump: must move the cursor to a definition line, and it must be
    // observable (the one command with a checkable side effect). The jump
    // is asynchronous (outline parse → cursor move), so the check polls
    // until the cursor lands or the deadline passes.
    const pollForMove = async (start: number, label: string): Promise<void> => {
      const deadline = Date.now() + 8000;
      let after = editor.selection.active.line;
      while (after === start && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
        after = editor.selection.active.line;
      }
      assert.ok(
        after !== start,
        `${label} should move the cursor (was line ${start + 1}, now ${after + 1})`
      );
    };

    const jump1Start = editor.selection.active.line;
    await runTask('Jump to next definition', 'spatial-code.jumpNext', () =>
      pollForMove(jump1Start, 'jumpNext')
    );
    // Jump again: from a definition, "next" must still advance, which also
    // gives jumpPrev a real earlier target (from the first definition,
    // "previous" correctly stays put by design).
    const jump2Start = editor.selection.active.line;
    await runTask('Jump to next definition again', 'spatial-code.jumpNext', () =>
      pollForMove(jump2Start, 'jumpNext (second)')
    );
    const jumpPrevStart = editor.selection.active.line;
    await runTask('Jump to previous definition', 'spatial-code.jumpPrev', () =>
      pollForMove(jumpPrevStart, 'jumpPrev')
    );
    await runTask('Speak selection (nothing selected → notice)', 'spatial-code.readSelection');

    // ── Narration trace: what a user would hear along a scripted path ──
    const parser = new AstParser(ROOT);
    const text = editor.document.getText();
    const lines = text.split('\n');
    const step = Math.max(1, Math.floor(lines.length / 12));
    let lastStack: ConstructInfo[] = [];
    const trace: TraceEntry[] = [];
    for (let line = 0; line < lines.length; line += step) {
      const result = await parser.describeAtCursor(
        text,
        line,
        Math.min(2, Math.max(0, lines[line]?.length ?? 0)),
        editor.document.languageId
      );
      if (!result.success) continue;
      const narration = buildNarration(
        lastStack,
        result.constructStack,
        'standard',
        result.scopeDepth
      );
      lastStack = result.constructStack;
      const spoken = narration.narrate
        ? narration.text
        : result.lineSpeech
          ? `Line ${line + 1}. ${result.lineSpeech}`
          : '';
      if (spoken) trace.push({ line: line + 1, depth: result.scopeDepth, narration: spoken });
    }
    await parser.dispose();

    const passedCount = tasks.filter((t) => t.passed).length;
    report = {
      generatedAt: new Date().toISOString(),
      extensionId: EXTENSION_ID,
      fixture: path.basename(FIXTURE),
      tasks,
      taskPassRate: Number(((passedCount / tasks.length) * 100).toFixed(1)),
      narrationTrace: trace,
      notes,
    };
    fs.writeFileSync(
      path.join(REPORTS_DIR, 'e2e-walkthrough.json'),
      JSON.stringify(report, null, 2),
      'utf8'
    );

    assert.strictEqual(
      passedCount,
      tasks.length,
      `walkthrough tasks must all pass: ${JSON.stringify(tasks, null, 2)}`
    );
  });
});
