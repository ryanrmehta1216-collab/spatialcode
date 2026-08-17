/**
 * Human-sounding filler words — pure, testable module.
 *
 * Perfectly scripted speech sounds robotic. A small, randomized chance of
 * a filler word ("um", "uh", "so", "you know") at a natural pause makes
 * narration sound like a person thinking aloud. Fillers are only ever
 * placed at clause boundaries (after a comma or a sentence-ending period)
 * so code identifiers, parameter lists and values are never split up, and
 * short utterances stay crisp. The overall density stays low so it never
 * becomes annoying — just human.
 *
 * This module is deliberately free of any DOM/VS Code dependency so it can
 * be unit-tested (see src/test/humanize.test.ts) and shared between the
 * webview (browser bundle) and the extension host (tests).
 */

/** Opening fillers — carry no trailing comma; the template adds one. */
export const STARTER_FILLERS = [
  'okay so',
  'so',
  'um',
  'uh',
  'alright',
  'right so',
  'you know',
];

/** Mid-sentence fillers, inserted after a comma or sentence period. */
export const CLAUSE_FILLERS = [
  'um',
  'uh',
  'you know',
  'like',
  'I mean',
  'sort of',
  'hmm',
];

/**
 * Pick a pseudo-random element from a list. The random source is
 * injectable for deterministic tests (defaults to Math.random).
 */
export function pick<T>(list: T[], random: () => number = Math.random): T {
  return list[Math.floor(random() * list.length)];
}

/**
 * Add a natural filler word to a spoken sentence with the given
 * probability (0..1), gated on the `enabled` flag. Never touches short
 * utterances, and only inserts at punctuation boundaries so code terms
 * stay intact.
 *
 * @param text    The sentence to speak.
 * @param chance  Probability (0..1) that a filler is added.
 * @param enabled Master switch — when false the text passes through unchanged.
 * @param random  Injectable random source for deterministic tests.
 */
export function humanize(
  text: string,
  chance: number,
  enabled: boolean,
  random: () => number = Math.random
): string {
  if (!enabled || !text) return text;
  if (text.length < 30) return text; // short utterances stay crisp
  const roll = random();
  if (roll < chance * 0.55) {
    // Opening filler, like a person warming up: "so, line 12..."
    return `${pick(STARTER_FILLERS, random)}, ${text}`;
  }
  if (roll < chance) {
    // Mid-sentence filler at a natural pause. Prefer the first comma;
    // otherwise a sentence-ending period followed by a capital letter.
    const commaIdx = text.search(/,\s+/);
    if (commaIdx !== -1) {
      return `${text.slice(0, commaIdx + 1)} ${pick(CLAUSE_FILLERS, random)},${text.slice(commaIdx + 1)}`;
    }
    const sentenceIdx = text.search(/\.\s+[A-Z]/);
    if (sentenceIdx !== -1) {
      return `${text.slice(0, sentenceIdx + 2)} ${pick(CLAUSE_FILLERS, random)},${text.slice(sentenceIdx + 2)}`;
    }
  }
  return text;
}
