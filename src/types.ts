/**
 * SpatialCode shared type definitions.
 * These types are used across both the extension host (Node.js)
 * and the hidden webview (browser) contexts for message passing.
 */

/**
 * Messages sent from the extension host to the hidden webview
 * to trigger spatial audio cues.
 */
export interface AudioCueMessage {
  /** AST scope depth at the cursor position (0 = top-level) */
  scopeDepth: number;
  /** The language of the current document */
  language: SupportedLanguage | 'unknown';
  /** The type of the deepest AST node at cursor (for debug/info) */
  nodeType: string;
  /** Whether this is a scope change (vs same scope) */
  scopeChanged: boolean;
  /** Line number of the cursor (1-indexed, for context) */
  lineNumber: number;
  /** Human-readable label of the nearest construct (e.g. 'function') */
  constructLabel: string;
  /** Name of the nearest construct (e.g. 'fetchData') */
  constructName: string;
  /** Construct family for timbre selection: function|class|loop|conditional|block|other */
  constructFamily: string;
  /** Rule-based spoken description (local, no external services) */
  speechText: string;
  /**
   * Whether the webview should speak this cue's speechText.
   * Set by the extension host's GPS narration logic (verbosity-aware,
   * enter/leave detection). Tones always play regardless.
   */
  narrate: boolean;
}

/**
 * A construct on the ancestor chain from the cursor to the root.
 * Ordered outermost-first; the last entry is the nearest construct.
 */
export interface ConstructInfo {
  /** Human label, e.g. 'function' */
  label: string;
  /** Name if any, e.g. 'fetchData' (empty for anonymous) */
  name: string;
  /** Timbre family */
  family: string;
  /** 1-indexed start line of the construct (disambiguates anonymous ones) */
  line: number;
  /**
   * A full human sentence describing this construct, e.g.
   * "the function fetchData, which takes 2 parameters: url, options".
   * Used by GPS announcements so entering a function sounds like a person
   * explaining the code, not a beep with a label.
   */
  detail: string;
}

/**
 * One spoken segment of a structure-aware "read script".
 * The webview speaks these sequentially, pausing longer at deeper depths
 * and playing a short tone at block boundaries.
 */
export interface ReadSegment {
  /** Text to speak */
  text: string;
  /** AST scope depth of this segment (0 = top-level) */
  depth: number;
  /** What kind of segment this is (boundary vs statement) */
  boundary: 'enter' | 'exit' | 'statement';
}

/**
 * One entry in a file outline / audio map.
 */
export interface OutlineEntry {
  /** Human label, e.g. 'function' */
  label: string;
  /** Name if any */
  name: string;
  /** 1-indexed line */
  line: number;
  /** Scope depth */
  depth: number;
  /** Timbre family for the map tone */
  family: string;
  /**
   * Short spoken detail for this entry, e.g. "takes 2 parameters" or
   * "has 4 methods". Used by outline speech and audio-map labels so a
   * listener hears what a definition is about, not just its name.
   */
  detail?: string;
}

/**
 * How chatty SpatialCode is as you move through code.
 */
export type Verbosity = 'whisper' | 'standard' | 'detailed';

/**
 * Messages sent from the webview back to the extension host.
 */
export interface WebviewResponseMessage {
  type:
    | 'audio-ready'
    | 'audio-error'
    | 'audio-state'
    | /** JSON array of installed TTS voice names */
      'voices'
    | /** Speech-synthesis availability (payload 'unavailable' when missing) */
      'speech-state';
  payload?: string;
}

/**
 * Result of an AST parse operation.
 */
export interface ParseResult {
  /** The calculated scope depth at the cursor position */
  scopeDepth: number;
  /** The type of the deepest node at the cursor */
  nodeType: string;
  /** The full text of the node at cursor */
  nodeText: string;
  /** Whether the parse was successful */
  success: boolean;
  /** Error message if parsing failed */
  errorMessage?: string;
}

/**
 * Supported languages for spatial audio mapping.
 * Each language has a corresponding tree-sitter WASM grammar.
 */
export type SupportedLanguage =
  | 'python'
  | 'c'
  | 'javascript'
  | 'typescript'
  | 'tsx'
  | 'go'
  | 'rust'
  | 'ruby';

/**
 * Configuration interface for spatial audio parameters.
 * Users can customize these via VS Code settings.
 */
export interface SpatialAudioConfig {
  /** Master volume (0.0 to 1.0) */
  volume: number;
  /** Base frequency for the tone (Hz) */
  baseFrequency: number;
  /** Frequency drop per depth level (Hz) */
  frequencyDropPerLevel: number;
  /** Pan spread per depth level (0.0 to 1.0) */
  panSpreadPerLevel: number;
  /** Duration of the audio cue (ms) */
  cueDurationMs: number;
  /** Enable/disable audio cues */
  enabled: boolean;
}
