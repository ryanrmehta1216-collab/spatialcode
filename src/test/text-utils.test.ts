import * as assert from 'assert';
import {
  buildHelpSpeech,
  cleanDiagnosticMessage,
  cleanTerminalOutput,
} from '../text-utils';

suite('text-utils', () => {
  suite('cleanDiagnosticMessage', () => {
    test('strips quotes and backticks for speech', () => {
      assert.strictEqual(
        cleanDiagnosticMessage("Cannot find name 'foo'"),
        'Cannot find name foo'
      );
      assert.strictEqual(
        cleanDiagnosticMessage('Type `x` is not assignable'),
        'Type x is not assignable'
      );
    });

    test('collapses whitespace and trims', () => {
      assert.strictEqual(
        cleanDiagnosticMessage('   Type    error   '),
        'Type error'
      );
    });

    test('handles empty and already-clean input', () => {
      assert.strictEqual(cleanDiagnosticMessage(''), '');
      assert.strictEqual(
        cleanDiagnosticMessage('no punctuation here'),
        'no punctuation here'
      );
    });
  });

  suite('cleanTerminalOutput', () => {
    test('strips ANSI color codes', () => {
      assert.strictEqual(
        cleanTerminalOutput('\x1b[31merror\x1b[0m: build failed'),
        'error: build failed'
      );
    });

    test('strips OSC escape sequences', () => {
      assert.strictEqual(
        cleanTerminalOutput('\x1b]0;My Title\x07hello'),
        'hello'
      );
    });

    test('caps long output with an ellipsis', () => {
      const long = 'a'.repeat(300);
      const out = cleanTerminalOutput(long);
      assert.ok(out.length <= 200, `length ${out.length}`);
      assert.ok(out.endsWith('...'), out);
    });
  });

  suite('buildHelpSpeech', () => {
    test('covers the core command surface', () => {
      const help = buildHelpSpeech();
      assert.ok(help.includes('tour the whole file'), help);
      assert.ok(help.includes('where am I'), help);
      assert.ok(help.includes('stop talking'), help);
      assert.ok(help.includes('list the available voices'), help);
    });
  });
});
