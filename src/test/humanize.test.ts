import * as assert from 'assert';
import {
  humanize,
  pick,
  STARTER_FILLERS,
  CLAUSE_FILLERS,
} from '../humanize';

const ALL_FILLERS = [...STARTER_FILLERS, ...CLAUSE_FILLERS];
const LONG_WITH_COMMA =
  'This is a long enough sentence, with a comma to pause at.';
const always = (value: number): (() => number) => () => value;

suite('humanize (filler words)', () => {
  test('returns text unchanged when disabled', () => {
    assert.strictEqual(humanize(LONG_WITH_COMMA, 1, false, always(0)), LONG_WITH_COMMA);
  });

  test('returns text unchanged when chance is 0', () => {
    assert.strictEqual(humanize(LONG_WITH_COMMA, 0, true, always(0)), LONG_WITH_COMMA);
  });

  test('returns empty text unchanged', () => {
    assert.strictEqual(humanize('', 1, true, always(0)), '');
  });

  test('short utterances stay crisp even at chance 1', () => {
    const short = 'Line 5: blank';
    assert.strictEqual(humanize(short, 1, true, always(0)), short);
  });

  test('early roll prepends a starter filler, preserving the text', () => {
    const out = humanize(LONG_WITH_COMMA, 1, true, always(0)); // roll 0 < 0.55
    assert.notStrictEqual(out, LONG_WITH_COMMA);
    assert.ok(out.startsWith(`${STARTER_FILLERS[0]}, `));
    assert.ok(out.includes(LONG_WITH_COMMA));
  });

  test('mid roll inserts a clause filler after the comma, keeping both halves', () => {
    const out = humanize(LONG_WITH_COMMA, 1, true, always(0.7)); // 0.7 < 1 → clause path
    assert.notStrictEqual(out, LONG_WITH_COMMA);
    assert.ok(out.includes('This is a long enough sentence'));
    assert.ok(out.includes('with a comma to pause at.'));
    assert.ok(ALL_FILLERS.some((f) => out.includes(f)));
  });

  test('falls back to a sentence-ending period when there is no comma', () => {
    const text = 'This is a fairly long first sentence. With a second sentence right here.';
    const out = humanize(text, 1, true, always(0.7));
    assert.notStrictEqual(out, text);
    assert.ok(out.includes('This is a fairly long first sentence'));
    assert.ok(out.includes('With a second sentence right here.'));
    assert.ok(ALL_FILLERS.some((f) => out.includes(f)));
  });

  test('never splits decimals or ranges: no boundary → unchanged', () => {
    // '12.5 you' has a period NOT followed by whitespace, and there is no
    // comma anywhere — the clause path must no-op.
    const noBoundary =
      'On line 12.5 you have a fairly long statement without any comma inside it';
    assert.strictEqual(humanize(noBoundary, 1, true, always(0.7)), noBoundary);
  });

  test('pick uses the injected random source', () => {
    assert.strictEqual(pick(STARTER_FILLERS, always(0)), STARTER_FILLERS[0]);
    assert.strictEqual(
      pick(CLAUSE_FILLERS, always(0.99)),
      CLAUSE_FILLERS[Math.floor(0.99 * CLAUSE_FILLERS.length)]
    );
  });
});
