/**
 * Webview message handler — the host↔webview boundary on the webview side.
 *
 * Extracted out of index.ts so the message routing (control messages,
 * audio cues, config parsing, queueing) can be unit-tested with fakes
 * instead of a browser (src/test/message-handler.test.ts). index.ts wires
 * this class to the real audio engine, speech synthesis, and DOM.
 *
 * Responsibilities:
 *   - Validate every incoming message (runtime schema guard, see
 *     src/message-protocol.ts) so a host/webview bundle drift fails loudly.
 *   - Route control messages to the audio engine / speech layer.
 *   - Queue audio cues while the AudioContext is blocked by autoplay
 *     policy — but keep only the LATEST cue, so audio never replays a
 *     stale burst when it finally initializes.
 */

import type { AudioCueMessage, OutlineEntry, ReadSegment } from '../types';
import {
  isAudioCueMessage,
  parseAudioConfigPayload,
  parseBooleanPayload,
  parseNumberPayload,
} from '../message-protocol';
import type { AudioConfigUpdates } from '../message-protocol';

/** The slice of the audio engine the handler drives. */
export interface AudioEngineLike {
  playCue(scopeDepth: number, constructFamily?: string): void;
  setEnabled(enabled: boolean): void;
  setVolume(volume: number): void;
  setTonesEnabled(enabled: boolean): void;
  updateConfig(updates: AudioConfigUpdates): void;
}

/** Everything the handler needs from the webview shell (index.ts). */
export interface MessageHandlerDeps {
  engine: AudioEngineLike;
  isAudioReady(): boolean;
  initAudio(): Promise<boolean>;
  speak(text: string): void;
  playReadScript(segments: ReadSegment[], intro?: string): void;
  playAudioMap(entries: OutlineEntry[]): void;
  stopSpeech(): void;
  setSpeechEnabled(enabled: boolean): void;
  setSpeechRate(rate: number): void;
  setSpeechFillers(enabled: boolean): void;
  setSpeechVoice(name: string): void;
  onUnknownMessage(type: string): void;
}

/** Only the most recent cue is worth keeping while audio initializes. */
const MAX_PENDING_CUES = 1;

/**
 * Routes host messages to the audio/speech layers. Owns the pending-cue
 * queue so a burst of stale cues can never be replayed on init.
 */
export class WebviewMessageHandler {
  private pendingCues: AudioCueMessage[] = [];

  constructor(private readonly deps: MessageHandlerDeps) {}

  /**
   * Handle one message from the extension host. Control messages carry a
   * string `type`; audio cues are AudioCueMessage-shaped and validated at
   * runtime. Anything else is reported (not silently dropped).
   */
  handle(message: AudioCueMessage | Record<string, unknown>): void {
    if ('type' in message && typeof message.type === 'string') {
      this.handleControl(message as Record<string, unknown>);
      return;
    }
    if (isAudioCueMessage(message)) {
      this.handleCue(message);
      return;
    }
    this.deps.onUnknownMessage(
      typeof message === 'object' && message !== null
        ? String((message as Record<string, unknown>).type ?? 'no-type')
        : 'no-type'
    );
  }

  /**
   * Called the moment the AudioContext becomes ready (user gesture granted
   * or autoplay unblocked). Flushes the single most recent queued cue —
   * never a stale backlog.
   */
  onAudioReady(): void {
    const latest = this.pendingCues[this.pendingCues.length - 1];
    this.pendingCues = [];
    if (latest) this.playCue(latest);
  }

  /** Play a validated cue: tone + (optionally) narration. */
  private playCue(message: AudioCueMessage): void {
    // The tone is a function of depth + construct family only; whether the
    // scope CHANGED is the extension host's narration decision (buildNarration
    // verbosity logic), not the engine's — the flag is not passed.
    this.deps.engine.playCue(message.scopeDepth, message.constructFamily);
    // GPS narration: the extension host decides WHAT to say and WHEN
    // (verbosity-aware enter/leave detection). We only execute it.
    if (message.narrate && message.speechText) {
      this.deps.speak(message.speechText);
    }
  }

  /** Cue routing: queue while audio is blocked, play when ready. */
  private handleCue(message: AudioCueMessage): void {
    if (!this.deps.isAudioReady()) {
      // Keep only the latest cue — position cues are idempotent (they
      // describe the cursor's current spot), and a backlog would replay
      // as a machine-gun burst the moment audio initializes.
      //
      // NOTE: with MAX_PENDING_CUES === 1 this is a plain overwrite.
      // A "keep the last N" spread like
      //   [...this.pendingCues.slice(-(MAX_PENDING_CUES - 1)), message]
      // is a silent footgun at N=1: slice(-0) is slice(0) — the WHOLE
      // array — so the queue would grow unbounded instead of capping.
      // Written out explicitly, no -0 trap.
      if (MAX_PENDING_CUES <= 1) {
        this.pendingCues = [message];
        return;
      }
      this.pendingCues = [
        ...this.pendingCues.slice(-(MAX_PENDING_CUES - 1)),
        message,
      ];
      return;
    }
    this.playCue(message);
  }

  /** Route a control message by type. */
  private handleControl(message: Record<string, unknown>): void {
    const type = message.type;
    const payload = message.payload;
    switch (type) {
      case 'init-audio':
        // Deferred until a user-gesture signal from the host; when the
        // context finally runs, flush the single latest queued cue.
        void this.deps.initAudio().then((ok) => {
          if (ok) this.onAudioReady();
        });
        return;
      case 'set-enabled':
        // Strict parsing: only 'true' enables. The host always sends an
        // explicit 'true'/'false', so this is identical in practice to the
        // old `payload !== 'false'` (but rejects garbage instead of
        // silently enabling).
        this.deps.engine.setEnabled(parseBooleanPayload(payload, false));
        return;
      case 'set-volume':
        // Fallback matches the canonical product default (0.5) so a
        // malformed payload can never silently reset the volume to a
        // different value than the one declared in package.json.
        this.deps.engine.setVolume(parseNumberPayload(payload, 0.5));
        return;
      case 'speak':
        this.deps.speak(typeof payload === 'string' ? payload : '');
        return;
      case 'read-script': {
        const segments = (message as { segments?: ReadSegment[] }).segments;
        if (Array.isArray(segments)) {
          this.deps.playReadScript(
            segments,
            (message as { intro?: string }).intro
          );
        }
        return;
      }
      case 'play-map': {
        const entries = (message as { entries?: OutlineEntry[] }).entries;
        if (Array.isArray(entries)) {
          this.deps.playAudioMap(entries);
        }
        return;
      }
      case 'set-speech-enabled':
        this.deps.setSpeechEnabled(parseBooleanPayload(payload, true));
        return;
      case 'set-speech-rate':
        // parseNumberPayload already guarantees a finite fallback.
        this.deps.setSpeechRate(parseNumberPayload(payload, 1));
        return;
      case 'set-speech-fillers':
        this.deps.setSpeechFillers(parseBooleanPayload(payload, false));
        return;
      case 'set-speech-voice':
        this.deps.setSpeechVoice(typeof payload === 'string' ? payload : '');
        return;
      case 'stop-speech':
        this.deps.stopSpeech();
        return;
      case 'set-tones':
        this.deps.engine.setTonesEnabled(parseBooleanPayload(payload, false));
        return;
      case 'set-audio-config':
        this.deps.engine.updateConfig(parseAudioConfigPayload(payload));
        return;
      default:
        // handle() guarantees `type` is a string before routing here, but
        // the Record<string, unknown> cast erases that narrowing — coerce
        // so garbage can never flow into the string-typed report callback.
        this.deps.onUnknownMessage(
          typeof type === 'string' ? type : String(type)
        );
    }
  }
}
