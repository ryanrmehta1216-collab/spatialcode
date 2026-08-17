/**
 * Pure text-formatting helpers for spoken output.
 *
 * Extracted from extension.ts so they can be unit-tested directly (see
 * src/test/text-utils.test.ts). These functions have no VS Code or DOM
 * dependencies — text in, text out.
 */

/**
 * Clean a VS Code diagnostic message for speech: strip wrapping quotes and
 * backticks ("Cannot find name 'foo'" → "Cannot find name foo").
 */
export function cleanDiagnosticMessage(message: string): string {
  // Strip every quote and backtick anywhere in the message so
  // "Cannot find name 'foo'" reads as "Cannot find name foo", not
  // with quote symbols spoken mid-sentence by the TTS.
  return message
    .replace(/['"`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Strip ANSI escape sequences (colors, cursor movement, OSC codes) from
 * terminal output so TTS reads plain text, not escape soup. Caps length.
 */
export function cleanTerminalOutput(data: string): string {
  let out = data
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '') // CSI sequences
    .replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '') // OSC sequences
    .replace(/\x1b[()][0-9A-B]/g, '') // charset select
    .replace(/\x1b[=>]/g, '') // keypad modes
    .replace(/\s+/g, ' ')
    .trim();
  if (out.length > 200) {
    out = `${out.slice(0, 197)}...`;
  }
  return out;
}

/**
 * Spoken cheat-sheet for the help command — the whole command surface,
 * so a blind user never has to find the README to get started.
 */
export function buildHelpSpeech(): string {
  return (
    'Help. SpatialCode commands. ' +
    'Ctrl alt T, tour the whole file. Ctrl alt shift T, tour the codebase. ' +
    'Ctrl alt R, read the current function aloud. Ctrl alt shift R, read the whole file aloud. ' +
    'Ctrl alt L, speak the current line. Ctrl alt F, speak the enclosing function. ' +
    'Ctrl alt O, speak the file outline. Ctrl alt M, hear the file as an audio map. ' +
    'Ctrl alt W, where am I. Ctrl alt G, jump to a definition by name. ' +
    'Ctrl alt D, where is the word under the cursor defined. ' +
    'Ctrl alt up and down arrows, jump to the previous and next definition. ' +
    'Ctrl alt S, read the current selection aloud. ' +
    'Ctrl alt open bracket, speak slower. Ctrl alt close bracket, speak faster. ' +
    'Ctrl alt V, list the available voices. ' +
    'Ctrl alt escape, stop talking. Ctrl shift A, toggle SpatialCode on and off.'
  );
}
