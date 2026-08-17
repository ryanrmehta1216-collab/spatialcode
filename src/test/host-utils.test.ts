import * as assert from 'assert';
import {
  buildNarration,
  contentChangeToEdit,
  debounce,
  EXT_TO_LANGUAGE,
} from '../host-utils';
import type { ConstructInfo } from '../types';

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function makeFunction(name: string, line: number): ConstructInfo {
  return {
    label: 'function',
    name,
    family: 'function',
    line,
    detail: `the function ${name}`,
  };
}

function makeLoop(line: number): ConstructInfo {
  return {
    label: 'for loop',
    name: '',
    family: 'loop',
    line,
    detail: 'the for loop',
  };
}

function makeConditional(line: number): ConstructInfo {
  return {
    label: 'if statement',
    name: '',
    family: 'conditional',
    line,
    detail: 'the if statement',
  };
}

suite('host-utils', () => {
  suite('debounce', () => {
    test('does not call before the delay elapses', async () => {
      let calls = 0;
      const fn = debounce(() => {
        calls++;
      }, 30);
      fn();
      await sleep(10);
      assert.strictEqual(calls, 0);
      await sleep(40);
      assert.strictEqual(calls, 1);
    });

    test('calls once after a burst of rapid calls', async () => {
      let calls = 0;
      const fn = debounce(() => {
        calls++;
      }, 30);
      fn();
      fn();
      fn();
      await sleep(80);
      assert.strictEqual(calls, 1);
    });

    test('passes the arguments of the final call', async () => {
      let received = 0;
      const fn = debounce((n: number) => {
        received = n;
      }, 30);
      fn(1);
      fn(2);
      fn(3);
      await sleep(80);
      assert.strictEqual(received, 3);
    });

    test('keeps separate instances independent', async () => {
      let first = 0;
      let second = 0;
      const a = debounce(() => {
        first++;
      }, 30);
      const b = debounce(() => {
        second++;
      }, 30);
      a();
      await sleep(60);
      assert.strictEqual(first, 1);
      assert.strictEqual(second, 0);
    });
  });

  suite('contentChangeToEdit', () => {
    test('builds the edit descriptor for a single-line insert', () => {
      const edit = contentChangeToEdit({
        range: {
          start: { line: 2, character: 4 },
          end: { line: 2, character: 4 },
        },
        rangeOffset: 30,
        rangeLength: 0,
        text: 'xy',
      });
      assert.strictEqual(edit.startIndex, 30);
      assert.strictEqual(edit.oldEndIndex, 30);
      assert.strictEqual(edit.newEndIndex, 32);
      assert.deepStrictEqual(edit.startPosition, { row: 2, column: 4 });
      assert.deepStrictEqual(edit.newEndPosition, { row: 2, column: 6 });
    });

    test('bumps the row count for a multi-line insert', () => {
      const edit = contentChangeToEdit({
        range: {
          start: { line: 2, character: 4 },
          end: { line: 2, character: 4 },
        },
        rangeOffset: 30,
        rangeLength: 0,
        text: 'a\nb',
      });
      assert.strictEqual(edit.newEndIndex, 33);
      assert.deepStrictEqual(edit.newEndPosition, { row: 3, column: 1 });
    });

    test('maps a deletion to oldEndIndex via rangeLength', () => {
      const edit = contentChangeToEdit({
        range: {
          start: { line: 2, character: 4 },
          end: { line: 2, character: 9 },
        },
        rangeOffset: 30,
        rangeLength: 5,
        text: '',
      });
      assert.strictEqual(edit.oldEndIndex, 35);
      assert.strictEqual(edit.newEndIndex, 30);
      assert.deepStrictEqual(edit.oldEndPosition, { row: 2, column: 9 });
    });
  });

  suite('buildNarration', () => {
    test('never narrates in whisper mode', () => {
      const r = buildNarration(
        [makeFunction('a', 1)],
        [makeFunction('b', 5)],
        'whisper',
        1
      );
      assert.strictEqual(r.narrate, false);
    });

    test('stays quiet when the stack is unchanged', () => {
      const stack = [makeFunction('a', 1)];
      const r = buildNarration(stack, stack, 'standard', 1);
      assert.strictEqual(r.narrate, false);
      assert.strictEqual(r.text, '');
    });

    test('announces entering a function', () => {
      const r = buildNarration([], [makeFunction('fetchData', 12)], 'standard', 1);
      assert.strictEqual(r.narrate, true);
      assert.ok(r.text.includes('Now inside the function fetchData'));
    });

    test('announces leaving a function with a natural closer', () => {
      const r = buildNarration([makeFunction('fetchData', 12)], [], 'standard', 1);
      assert.strictEqual(r.narrate, true);
      assert.ok(r.text.includes("That's the end of the function fetchData"));
    });

    test('skips conditional-only entries at standard verbosity', () => {
      const r = buildNarration([], [makeConditional(3)], 'standard', 1);
      assert.strictEqual(r.narrate, false);
    });

    test('announces loops at standard verbosity', () => {
      const r = buildNarration([], [makeLoop(20)], 'standard', 1);
      assert.strictEqual(r.narrate, true);
      assert.ok(r.text.includes('Now inside the for loop'));
    });

    test('detailed verbosity announces conditionals and appends depth', () => {
      const r = buildNarration([], [makeConditional(3)], 'detailed', 2);
      assert.strictEqual(r.narrate, true);
      assert.ok(r.text.includes('Now inside the if statement'));
      assert.ok(r.text.includes('at nesting depth 2'));
    });
  });

  suite('EXT_TO_LANGUAGE', () => {
    test('maps known extensions to language IDs', () => {
      assert.strictEqual(EXT_TO_LANGUAGE['.py'], 'python');
      assert.strictEqual(EXT_TO_LANGUAGE['.ts'], 'typescript');
      assert.strictEqual(EXT_TO_LANGUAGE['.tsx'], 'typescriptreact');
      assert.strictEqual(EXT_TO_LANGUAGE['.rs'], 'rust');
      assert.strictEqual(EXT_TO_LANGUAGE['.rb'], 'ruby');
      assert.strictEqual(EXT_TO_LANGUAGE['.cpp'], 'cpp');
    });

    test('returns undefined for unknown extensions', () => {
      assert.strictEqual(EXT_TO_LANGUAGE['.java'], undefined);
      assert.strictEqual(EXT_TO_LANGUAGE['.cs'], undefined);
      assert.strictEqual(EXT_TO_LANGUAGE[''], undefined);
    });
  });
});
