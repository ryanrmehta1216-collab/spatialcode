/**
 * Pure voice-name matching, shared between the webview (where the real
 * SpeechSynthesisVoice list lives) and the unit tests. No DOM dependency —
 * callers pass plain { name } objects.
 */

/**
 * Find the index of a voice whose name matches the configured voice name.
 * Prefers an exact (case-insensitive) match, then a substring match.
 * Returns -1 when no voice matches (caller falls back to the default).
 */
export function findMatchingVoiceIndex(
  voices: ReadonlyArray<{ name: string }>,
  name: string
): number {
  if (!name || voices.length === 0) return -1;
  const lower = name.toLowerCase();
  const exact = voices.findIndex((v) => v.name.toLowerCase() === lower);
  if (exact !== -1) return exact;
  return voices.findIndex((v) => v.name.toLowerCase().includes(lower));
}
