import * as assert from 'assert';
import { findMatchingVoiceIndex } from '../voice-match';

const VOICES = [
  { name: 'Microsoft David - English (United States)' },
  { name: 'Microsoft Zira - English (United States)' },
  { name: 'Google UK English Female' },
];

suite('voice-match', () => {
  test('exact match wins (case-insensitive)', () => {
    const idx = findMatchingVoiceIndex(
      VOICES,
      'microsoft david - english (united states)'
    );
    assert.strictEqual(idx, 0);
  });

  test('falls back to a substring match', () => {
    assert.strictEqual(findMatchingVoiceIndex(VOICES, 'Zira'), 1);
    assert.strictEqual(findMatchingVoiceIndex(VOICES, 'UK English'), 2);
  });

  test('returns -1 when nothing matches', () => {
    assert.strictEqual(findMatchingVoiceIndex(VOICES, 'Australian Male'), -1);
  });

  test('returns -1 for empty name or empty voice list', () => {
    assert.strictEqual(findMatchingVoiceIndex(VOICES, ''), -1);
    assert.strictEqual(findMatchingVoiceIndex([], 'David'), -1);
  });

  test('exact match beats an earlier substring match', () => {
    // Query 'david' matches voice 0 only as a substring ('David Smith'),
    // but equals voice 1 exactly. The exact-match pass must win even
    // though the substring pass alone would have returned index 0.
    const voices = [{ name: 'David Smith' }, { name: 'David' }];
    assert.strictEqual(findMatchingVoiceIndex(voices, 'david'), 1);
  });
});
