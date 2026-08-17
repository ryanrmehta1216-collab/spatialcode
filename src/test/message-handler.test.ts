import * as assert from 'assert';
import { WebviewMessageHandler } from '../webview/message-handler';
import type { MessageHandlerDeps } from '../webview/message-handler';
import type { AudioCueMessage, ReadSegment } from '../types';

/** Fake engine recording every call. */
class FakeEngine {
  cues: Array<{ depth: number; family?: string }> = [];
  enabled: boolean | undefined;
  volume: number | undefined;
  tones: boolean | undefined;
  config: Record<string, unknown> = {};

  playCue(depth: number, family?: string): void {
    this.cues.push({ depth, family });
  }
  setEnabled(v: boolean): void {
    this.enabled = v;
  }
  setVolume(v: number): void {
    this.volume = v;
  }
  setTonesEnabled(v: boolean): void {
    this.tones = v;
  }
  updateConfig(u: Record<string, unknown>): void {
    this.config = { ...this.config, ...u };
  }
}

function makeDeps(overrides?: Partial<MessageHandlerDeps>): {
  deps: MessageHandlerDeps;
  engine: FakeEngine;
  spoken: string[];
  scripts: ReadSegment[][];
  maps: unknown[][];
  stopped: number;
  unknown: string[];
  initResult: boolean;
} {
  const engine = new FakeEngine();
  const spoken: string[] = [];
  const scripts: ReadSegment[][] = [];
  const maps: unknown[][] = [];
  const state = {
    stopped: 0,
    unknown: [] as string[],
    initResult: true,
    deps: {} as MessageHandlerDeps,
  };
  state.deps = {
    engine,
    isAudioReady: () => true,
    initAudio: async () => state.initResult,
    speak: (t: string) => spoken.push(t),
    playReadScript: (s: ReadSegment[]) => scripts.push(s),
    playAudioMap: (e: unknown[]) => maps.push(e),
    stopSpeech: () => {
      state.stopped++;
    },
    setSpeechEnabled: () => {},
    setSpeechRate: () => {},
    setSpeechFillers: () => {},
    setSpeechVoice: () => {},
    onUnknownMessage: (t: string) => state.unknown.push(t),
    ...overrides,
  };
  // NOTE: numbers are copied by value, so `stopped` must be a LIVE getter.
  // The handler increments state.stopped AFTER this factory returns; a
  // snapshot (or a `...state` spread) would freeze it at 0 and fail the
  // assertion. Arrays (unknown, spoken, scripts, maps) are references and
  // stay live on their own.
  return {
    engine,
    spoken,
    scripts,
    maps,
    deps: state.deps,
    get stopped() {
      return state.stopped;
    },
    unknown: state.unknown,
    initResult: state.initResult,
  };
}

function cue(overrides?: Partial<AudioCueMessage>): AudioCueMessage {
  return {
    scopeDepth: 1,
    language: 'javascript',
    nodeType: 'call_expression',
    scopeChanged: true,
    lineNumber: 3,
    constructLabel: 'function',
    constructName: 'fetch',
    constructFamily: 'function',
    speechText: 'Calls fetch.',
    narrate: true,
    ...overrides,
  };
}

suite('WebviewMessageHandler', () => {
  test('routes a validated cue to the engine and speaks when narrate', () => {
    const { deps, engine, spoken } = makeDeps();
    const handler = new WebviewMessageHandler(deps);
    handler.handle(cue());
    assert.strictEqual(engine.cues.length, 1);
    assert.deepStrictEqual(engine.cues[0], {
      depth: 1,
      family: 'function',
    });
    assert.deepStrictEqual(spoken, ['Calls fetch.']);
  });

  test('does not speak when narrate is false', () => {
    const { deps, engine, spoken } = makeDeps();
    const handler = new WebviewMessageHandler(deps);
    handler.handle(cue({ narrate: false }));
    assert.strictEqual(engine.cues.length, 1);
    assert.strictEqual(spoken.length, 0);
  });

  test('rejects garbage that is neither a cue nor a control message', () => {
    const { deps, unknown } = makeDeps();
    const handler = new WebviewMessageHandler(deps);
    handler.handle({ hello: 'world' });
    assert.ok(unknown.length >= 1);
  });

  test('rejects an audio cue missing required fields (schema drift)', () => {
    const { deps, engine, unknown } = makeDeps();
    const handler = new WebviewMessageHandler(deps);
    handler.handle({ scopeDepth: 'not-a-number', narrate: true } as never);
    assert.strictEqual(engine.cues.length, 0);
    assert.ok(unknown.length >= 1);
  });

  test('queues cues while audio is blocked, flushing only the LATEST', () => {
    const { deps, engine } = makeDeps({
      isAudioReady: () => false,
    });
    const handler = new WebviewMessageHandler(deps);
    handler.handle(cue({ scopeDepth: 1, constructFamily: 'function' }));
    handler.handle(cue({ scopeDepth: 2, constructFamily: 'loop' }));
    handler.handle(cue({ scopeDepth: 3, constructFamily: 'class' }));
    assert.strictEqual(engine.cues.length, 0); // nothing played yet

    handler.onAudioReady();
    // Only the most recent cue is replayed — never a stale burst.
    assert.strictEqual(engine.cues.length, 1);
    assert.strictEqual(engine.cues[0].depth, 3);
  });

  test('init-audio flushes the latest queued cue when it succeeds', async () => {
    const { deps, engine } = makeDeps({
      isAudioReady: () => false,
    });
    const handler = new WebviewMessageHandler(deps);
    handler.handle(cue({ scopeDepth: 1 }));
    handler.handle(cue({ scopeDepth: 2 }));
    handler.handle({ type: 'init-audio' });
    await Promise.resolve(); // let the init promise settle
    assert.strictEqual(engine.cues.length, 1);
    assert.strictEqual(engine.cues[0].depth, 2);
  });

  test('control messages route to the engine and speech layers', () => {
    // NOTE: `stopped` is a live getter on the returned object (the handler
    // increments state AFTER makeDeps returns). Destructuring would read the
    // getter ONCE at destructure time and freeze the number at 0 — so keep
    // the object reference and read ctx.stopped at ASSERTION time.
    const ctx = makeDeps();
    const handler = new WebviewMessageHandler(ctx.deps);
    handler.handle({ type: 'set-enabled', payload: 'true' });
    handler.handle({ type: 'set-volume', payload: '0.7' });
    handler.handle({ type: 'set-tones', payload: 'true' });
    handler.handle({ type: 'speak', payload: 'hello' });
    handler.handle({ type: 'stop-speech' });
    handler.handle({ type: 'set-audio-config', payload: '{"volume":0.2}' });

    assert.strictEqual(ctx.engine.enabled, true);
    assert.strictEqual(ctx.engine.volume, 0.7);
    assert.strictEqual(ctx.engine.tones, true);
    assert.deepStrictEqual(ctx.spoken, ['hello']);
    assert.strictEqual(ctx.stopped, 1);
    assert.strictEqual(ctx.engine.config.volume, 0.2);
  });

  test('malformed numeric and JSON payloads fall back safely', () => {
    const { deps, engine } = makeDeps();
    const handler = new WebviewMessageHandler(deps);
    handler.handle({ type: 'set-volume', payload: 'not-a-number' });
    assert.strictEqual(engine.volume, 0.5); // canonical default fallback
    handler.handle({ type: 'set-audio-config', payload: '{broken json' });
    handler.handle({ type: 'set-audio-config', payload: '42' });
    assert.deepStrictEqual(engine.config, {}); // no crash, no partial config
  });

  test('unknown control message type is reported, not dropped silently', () => {
    const { deps, unknown } = makeDeps();
    const handler = new WebviewMessageHandler(deps);
    handler.handle({ type: 'some-future-message', payload: 'x' });
    assert.ok(unknown.includes('some-future-message'));
  });

  test('read-script and play-map route their payloads', () => {
    const { deps, scripts, maps } = makeDeps();
    const handler = new WebviewMessageHandler(deps);
    const seg: ReadSegment = { text: 'hi', depth: 0, boundary: 'statement' };
    handler.handle({ type: 'read-script', segments: [seg], intro: 'File.' });
    handler.handle({ type: 'play-map', entries: [{ label: 'fn', name: 'a', line: 1, depth: 0, family: 'function' }] });
    assert.strictEqual(scripts.length, 1);
    assert.deepStrictEqual(scripts[0], [seg]);
    assert.strictEqual(maps.length, 1);
  });
});
