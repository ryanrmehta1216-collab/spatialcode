/**
 * SpatialCode Webview Entry Point
 *
 * This script runs inside the hidden webview (browser context).
 * It bridges messages from the extension host to the Web Audio API engine,
 * handling initialization, autoplay restrictions, and audio cue playback.
 *
 * Communication:
 * - Receives: AudioCueMessage from extension host via acquireVsCodeApi().postMessage()
 * - Sends: WebviewResponseMessage back to extension host
 */

import { SpatialAudioEngine } from './audio-engine';
import { WebviewMessageHandler } from './message-handler';
import { humanize } from '../humanize';
import type {
  AudioCueMessage,
  OutlineEntry,
  ReadSegment,
  WebviewResponseMessage,
} from '../types';

/**
 * VS Code webview API type declaration.
 * `acquireVsCodeApi()` is injected by VS Code at runtime in webview contexts.
 */
interface VsCodeApi {
  postMessage(message: WebviewResponseMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi<T = unknown>(): VsCodeApi & {
  getState(): T | undefined;
  setState(state: T): void;
};

// Acquire the VS Code webview API for message passing
const vscodeApi = acquireVsCodeApi<AudioCueMessage>();

// Initialize the spatial audio engine
const audioEngine = new SpatialAudioEngine();

// Track state
let audioReady = false;

// ── Speech (local text-to-speech via the Web Speech API) ───────────────
let speechEnabled = true;
let speechRate = 1;
/**
 * Whether narration gets natural filler words ("um", "so", "you know").
 * Defaults to FALSE: the target audience is a screen-reader user who wants
 * maximum information density, and filler words are noise that slows
 * comprehension. Opt-in via spatialCode.speechFillers for a more
 * conversational demo tone.
 */
let speechFillers = false;
/** Name of the TTS voice to use for narration ('' = system default). */
let speechVoiceName = '';

/**
 * Narration session token. Incremented whenever ongoing speech is
 * cancelled (a new narration, a command, or user movement). The read
 * script and audio-map loops capture the token at start and abort the
 * moment it changes, so long readings stop instantly on interruption.
 */
let narrationSession = 0;

/** Cancel any ongoing speech (narration, read script, audio map). */
function cancelNarration(): void {
  narrationSession++;
  if (window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
}

/**
 * Speak text using the browser's built-in speech synthesis. Fully local,
 * zero external services. Falls back silently if speech is unavailable.
 * Interrupting speech also stops any in-progress read script or audio map.
 */
function speak(text: string, interrupt = true): void {
  if (!speechEnabled || !text) return;
  const synth = window.speechSynthesis;
  if (!synth) {
    console.log('[SpatialCode-Webview] Speech synthesis unavailable');
    // A blind user with no TTS would otherwise hear nothing with no
    // explanation — tell the extension host once so it can warn.
    reportSpeechUnavailable();
    return;
  }
  if (interrupt) {
    cancelNarration();
  }
  const utterance = new SpeechSynthesisUtterance(humanize(text, 0.3, speechFillers));
  applyVoice(utterance);
  utterance.rate = speechRate;
  utterance.pitch = 1;
  utterance.volume = 1;
  synth.speak(utterance);
}

// ── Voice selection & system reporting ─────────────────────────────────
// The filler-word logic lives in src/humanize.ts (pure, unit-tested). In
// this browser context we only resolve the configured voice and report
// the installed voices / missing-TTS state back to the extension host.

/** Resolve the configured voice name to a real SpeechSynthesisVoice. */
function findVoice(name: string): SpeechSynthesisVoice | undefined {
  const synth = window.speechSynthesis;
  if (!synth || !name) return undefined;
  const voices = synth.getVoices();
  const lower = name.toLowerCase();
  return (
    voices.find((v) => v.name.toLowerCase() === lower) ??
    voices.find((v) => v.name.toLowerCase().includes(lower))
  );
}

/** Apply the configured voice to an utterance (no-op when unset/not found). */
function applyVoice(u: SpeechSynthesisUtterance): void {
  const voice = findVoice(speechVoiceName);
  if (voice) u.voice = voice;
}

/** Report the installed TTS voices to the extension host (List Voices). */
function reportVoices(): void {
  const synth = window.speechSynthesis;
  if (!synth) return;
  const names = synth.getVoices().map((v) => v.name);
  if (names.length === 0) return;
  vscodeApi.postMessage({ type: 'voices', payload: JSON.stringify(names) });
}

/** Tell the extension host once when no speech synthesis exists at all. */
let reportedNoSpeech = false;
function reportSpeechUnavailable(): void {
  if (reportedNoSpeech) return;
  reportedNoSpeech = true;
  vscodeApi.postMessage({ type: 'speech-state', payload: 'unavailable' });
}

/**
 * Report a webview-side error to the extension host (visible in the
 * SpatialCode Output channel) so failures inside the DSP/TTS layer are
 * never silent. Throttled per message to avoid flooding the host.
 */
let lastReportedError = '';
function reportWebviewError(where: string, error: unknown): void {
  const message =
    error instanceof Error ? error.message : String(error ?? 'unknown error');
  const full = `${where}: ${message}`;
  console.error(`[SpatialCode-Webview] ${full}`);
  if (lastReportedError === full) return; // don't spam identical failures
  lastReportedError = full;
  vscodeApi.postMessage({ type: 'audio-error', payload: full });
}

// ── Structure-aware reading (read script) ──────────────────────────────
let readQueue: ReadSegment[] = [];

/**
 * Speak a read script (from 'read-function' / 'read-file' / 'tour-file')
 * sequentially. An optional intro line is spoken first (e.g. "File tour,
 * 12 blocks in this file").
 */
function playReadScript(segments: ReadSegment[], intro?: string): void {
  if (!audioReady) {
    console.log('[SpatialCode-Webview] Read script deferred until audio ready');
    return;
  }
  cancelNarration();
  if (!speechEnabled) {
    // Speech off: still mark block boundaries with quiet beacons
    for (const seg of segments) {
      if (seg.boundary === 'enter' || seg.boundary === 'exit') {
        audioEngine.playBoundaryTone(seg.depth);
      }
    }
    return;
  }
  readQueue = segments.slice();
  const synth = window.speechSynthesis;
  if (intro && synth) {
    const u = new SpeechSynthesisUtterance(humanize(intro, 0.5, speechFillers));
    applyVoice(u);
    u.rate = speechRate;
    let settled = false;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const advance = (): void => {
      if (settled) return;
      settled = true;
      if (watchdog !== undefined) clearTimeout(watchdog);
      processNextReadSegment(narrationSession);
    };
    u.onend = advance;
    u.onerror = advance;
    synth.speak(u);
    // Watchdog in case the engine never fires onend; cleared by `advance`.
    watchdog = setTimeout(advance, 12000);
    return;
  }
  processNextReadSegment(narrationSession);
}

/** Speak the next read-script segment, pausing by nesting depth. */
function processNextReadSegment(session: number): void {
  if (session !== narrationSession) return;
  const seg = readQueue.shift();
  if (!seg) return;

  // Boundary beacon at begin/end markers
  if (seg.boundary === 'enter' || seg.boundary === 'exit') {
    audioEngine.playBoundaryTone(seg.depth);
  }

  const synth = window.speechSynthesis;
  const pauseMs = 250 + seg.depth * 180; // deeper nesting → longer pause
  let settled = false;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const next = (): void => {
    if (settled) return;
    settled = true;
    if (watchdog !== undefined) clearTimeout(watchdog); // never overlap
    watchdog = setTimeout(() => processNextReadSegment(session), pauseMs);
  };

  if (synth && speechEnabled) {
    // Low filler density during long reads — a filler every ~7 sentences
    // keeps the tour flowing without feeling scripted or padded.
    const u = new SpeechSynthesisUtterance(humanize(seg.text, 0.15, speechFillers));
    applyVoice(u);
    u.rate = speechRate;
    u.onend = next;
    u.onerror = next;
    synth.speak(u);
    // Watchdog in case the engine never fires onend; cleared by `next` so
    // a long utterance can never be cut off by its own safety timer.
    watchdog = setTimeout(next, 15000);
  } else {
    next();
  }
}

// ── Audio map flyover ───────────────────────────────────────────────────
let mapQueue: OutlineEntry[] = [];

/** Play a file's structure as a spatial timeline of tones + names. */
function playAudioMap(entries: OutlineEntry[]): void {
  if (!audioReady) {
    console.log('[SpatialCode-Webview] Audio map deferred until audio ready');
    return;
  }
  cancelNarration();
  mapQueue = entries.slice();
  processNextMapEntry(narrationSession);
}

/** Play the next map entry: a depth tone, then its spoken name. */
function processNextMapEntry(session: number): void {
  if (session !== narrationSession) return;
  const entry = mapQueue.shift();
  if (!entry) return;

  audioEngine.playMapTone(entry.depth, entry.family);

  const synth = window.speechSynthesis;
  const label = `${entry.label}${entry.name ? ` ${entry.name}` : ''}, line ${entry.line}${entry.detail ? `, ${entry.detail}` : ''}`;
  let settled = false;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const next = (): void => {
    if (settled) return;
    settled = true;
    if (watchdog !== undefined) clearTimeout(watchdog);
    watchdog = setTimeout(() => processNextMapEntry(session), 420);
  };

  if (synth && speechEnabled) {
    const u = new SpeechSynthesisUtterance(label);
    applyVoice(u);
    u.rate = speechRate;
    u.onend = next;
    u.onerror = next;
    synth.speak(u);
    watchdog = setTimeout(next, 4000);
  } else {
    next();
  }
}

// The "Click to Enable 3D Spatial Audio" prompt in the webview HTML.
// It is hidden by default and shown only when the browser blocks audio
// (autoplay policy) so the user can grant the required user gesture.
const enablePrompt = document.getElementById('enable-prompt');

/** Toggle the enable prompt's visibility. */
function setEnablePromptVisible(visible: boolean): void {
  if (!enablePrompt) {
    return;
  }
  enablePrompt.style.display = visible ? 'block' : 'none';
}

/**
 * Attempt to initialize audio on user interaction.
 * Called when we receive an 'init-audio' message from the extension,
 * which is triggered by cursor movement (the user is actively editing).
 *
 * We defer creating the AudioContext until this point so the constructor
 * is tied more closely to a user-gesture signal. Multiple retries handle
 * cases where the browser delays granting audio permissions.
 */
async function tryInitAudio(): Promise<boolean> {
  if (audioReady) return true;

  // Attempt initialize — may fail if browser suspends AudioContext
  const success = await audioEngine.initialize();
  if (success) {
    audioReady = true;
    setEnablePromptVisible(false);
    // NOTE: the message handler owns the pending-cue queue and its flush
    // (WebviewMessageHandler.onAudioReady). Every audio-init path routes
    // through initAudioAndFlush() below so the flush has exactly one owner.
    vscodeApi.postMessage({
      type: 'audio-ready',
      payload: 'Audio context initialized and running',
    });
  } else {
    // Audio blocked by autoplay policy — surface the prompt so the user
    // can click it (a real user gesture) to enable audio.
    setEnablePromptVisible(true);
    vscodeApi.postMessage({
      type: 'audio-state',
      payload: `blocked (context: ${audioEngine.state})`,
    });
    console.log('[SpatialCode-Webview] Audio init deferred, will retry on next cursor move');
  }
  return success;
}

// Clicking the enable prompt grants the user gesture the autoplay
// policy requires, letting the AudioContext actually start.
enablePrompt?.addEventListener('click', () => {
  initAudioAndFlush().catch(console.error);
});

/**
 * Initialize audio and, on success, flush the single latest queued cue.
 * Single owner of the flush: the message handler owns the queue, so every
 * audio-init path (host 'init-audio' message, enable prompt click, DOM
 * click/keydown, DOMContentLoaded) funnels through here.
 */
async function initAudioAndFlush(): Promise<boolean> {
  const ok = await tryInitAudio();
  if (ok) messageHandler.onAudioReady();
  return ok;
}

/**
 * The single message boundary for everything the extension host sends.
 * Extracted into WebviewMessageHandler so the routing, validation and
 * cue-queueing logic is unit-testable (src/test/message-handler.test.ts);
 * this file only wires it to the real engine, speech, and DOM.
 */
const messageHandler = new WebviewMessageHandler({
  engine: audioEngine,
  isAudioReady: () => audioReady,
  initAudio: () => tryInitAudio(),
  speak,
  playReadScript,
  playAudioMap,
  stopSpeech: cancelNarration,
  setSpeechEnabled: (enabled: boolean) => {
    speechEnabled = enabled;
  },
  setSpeechRate: (rate: number) => {
    speechRate = rate;
  },
  setSpeechFillers: (enabled: boolean) => {
    speechFillers = enabled;
  },
  setSpeechVoice: (name: string) => {
    speechVoiceName = name;
  },
  onUnknownMessage: (type: string) => {
    console.log(`[SpatialCode-Webview] Ignoring unknown host message type: ${type}`);
  },
});

/**
 * Message bridge with a hard error boundary: any exception inside message
 * handling is reported to the extension host instead of dying silently in
 * the hidden panel (where nothing would ever surface it).
 */
window.addEventListener('message', (event: MessageEvent<AudioCueMessage | Record<string, unknown>>) => {
  try {
    messageHandler.handle(event.data);
  } catch (error) {
    reportWebviewError('message handler', error);
  }
});

// Global error boundary: any uncaught exception or unhandled rejection in
// the webview is reported to the extension host instead of dying silently
// in the hidden panel (where nothing would ever surface it).
window.addEventListener('error', (event) => {
  reportWebviewError('window error', event.error ?? event.message);
});
window.addEventListener('unhandledrejection', (event) => {
  reportWebviewError('unhandled rejection', event.reason);
});

/**
 * Initialize on load: set up the audio engine and notify the extension.
 */
document.addEventListener('DOMContentLoaded', () => {
  console.log('[SpatialCode-Webview] DOM ready');

  // Report installed voices (Chrome populates them asynchronously, so also
  // listen for voiceschanged and re-report when they arrive).
  reportVoices();
  const synth = window.speechSynthesis;
  if (synth) {
    synth.addEventListener('voiceschanged', reportVoices);
  }

  // Attempt audio init immediately (may be suspended due to autoplay policy)
  initAudioAndFlush().then((success) => {
    if (!success) {
      console.log('[SpatialCode-Webview] Audio not ready yet - waiting for user gesture');
    }
  });
});

// Listen for any user interaction to resume suspended audio context
document.addEventListener('click', () => {
  if (!audioReady) {
    initAudioAndFlush().catch(console.error);
  } else if (audioEngine.state === 'suspended') {
    audioEngine.resume().then((r) => {
      if (r) {
        vscodeApi.postMessage({ type: 'audio-ready', payload: 'resumed' });
      }
    });
  }
});

document.addEventListener('keydown', () => {
  if (!audioReady) {
    initAudioAndFlush().catch(console.error);
  } else if (audioEngine.state === 'suspended') {
    audioEngine.resume().then((r) => {
      if (r) {
        vscodeApi.postMessage({ type: 'audio-ready', payload: 'resumed' });
      }
    });
  }
});

// Signal that the webview is loaded
console.log('[SpatialCode-Webview] Loaded and listening for messages');
