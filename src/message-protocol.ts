/**
 * Runtime validation for the host ↔ webview message boundary.
 *
 * The protocol is typed at compile time (AudioCueMessage etc. in types.ts),
 * but the extension host and the webview are SEPARATE esbuild bundles —
 * a field rename on one side would drift silently and produce a dead
 * extension with no error. These tiny runtime guards are the cheap
 * insurance: they validate the messages that actually cross the wire,
 * and they are unit-tested (src/test/message-protocol.test.ts).
 */

import type { AudioCueMessage } from './types';

/**
 * Runtime guard: is this an audio-cue message (vs a control message or
 * garbage)? Checks every field the webview actually consumes, so a
 * schema drift on the host side fails loudly instead of silently.
 */
export function isAudioCueMessage(value: unknown): value is AudioCueMessage {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.scopeDepth === 'number' &&
    typeof v.scopeChanged === 'boolean' &&
    typeof v.constructFamily === 'string' &&
    typeof v.speechText === 'string' &&
    typeof v.narrate === 'boolean' &&
    typeof v.lineNumber === 'number' &&
    typeof v.language === 'string' &&
    typeof v.constructLabel === 'string' &&
    typeof v.constructName === 'string' &&
    typeof v.nodeType === 'string'
  );
}

/** Parse a control message's boolean payload ('true'/'false' → boolean). */
export function parseBooleanPayload(
  payload: unknown,
  fallback: boolean
): boolean {
  if (payload === 'true') return true;
  if (payload === 'false') return false;
  return fallback;
}

/** Parse a control message's numeric payload, falling back when unparsable. */
export function parseNumberPayload(payload: unknown, fallback: number): number {
  if (typeof payload !== 'string') return fallback;
  const n = Number.parseFloat(payload);
  return Number.isFinite(n) ? n : fallback;
}

/** Validated tone-synthesis config updates pushed to the audio engine. */
export interface AudioConfigUpdates {
  volume?: number;
  baseFrequency?: number;
  frequencyDropPerLevel?: number;
  cueDuration?: number; // seconds
}

/**
 * Parse the JSON 'set-audio-config' payload with validation: bad JSON or
 * non-number fields fall back to {} (no config change) instead of
 * crashing the webview or injecting NaN into the DSP engine.
 */
export function parseAudioConfigPayload(payload: unknown): AudioConfigUpdates {
  if (typeof payload !== 'string') return {};
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(payload) as Record<string, unknown>;
  } catch {
    return {};
  }
  const updates: AudioConfigUpdates = {};
  if (typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)) {
    updates.volume = parsed.volume;
  }
  if (
    typeof parsed.baseFrequency === 'number' &&
    Number.isFinite(parsed.baseFrequency)
  ) {
    updates.baseFrequency = parsed.baseFrequency;
  }
  if (
    typeof parsed.frequencyDropPerLevel === 'number' &&
    Number.isFinite(parsed.frequencyDropPerLevel)
  ) {
    updates.frequencyDropPerLevel = parsed.frequencyDropPerLevel;
  }
  if (
    typeof parsed.cueDurationMs === 'number' &&
    Number.isFinite(parsed.cueDurationMs)
  ) {
    updates.cueDuration = parsed.cueDurationMs / 1000; // ms → seconds
  }
  return updates;
}
