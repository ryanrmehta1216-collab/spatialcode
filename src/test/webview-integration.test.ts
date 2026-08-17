import * as assert from 'assert';

/**
 * Webview end-to-end integration test — closes the "audio channel is
 * unverified" gap. src/webview/index.ts is the wiring layer (message
 * handler → speech synthesis + Web Audio engine) that no unit test could
 * cover because it runs in a browser. This test stubs the browser globals
 * (window/document/speechSynthesis/AudioContext/acquireVsCodeApi), then
 * requires the REAL entry point and drives REAL protocol messages through
 * it, asserting the observable side effects: what gets spoken, what tones
 * hit the audio graph, queueing while audio is blocked, and cancellation.
 *
 * index.ts's `audioReady` flag is module-scoped and has no reset message,
 * so the "blocked" path is tested on a FRESH module instance (require
 * cache cleared) before the "ready" path.
 */

interface CapturedUtterance {
  text: string;
  rate: number;
  pitch: number;
  volume: number;
  voice: unknown;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}

const spoken: CapturedUtterance[] = [];
const posted: unknown[] = [];
let speechCancelled = 0;
let messageHandler: ((event: { data: unknown }) => void) | undefined;

// ── Fake Web Audio graph (mirrors audio-engine.test.ts) ───────────────
class FakeParam {
  value = 0;
  calls: string[] = [];
  setValueAtTime(v: number): void {
    this.value = v;
    this.calls.push(`set:${v}`);
  }
  linearRampToValueAtTime(v: number): void {
    this.value = v;
    this.calls.push(`lin:${v}`);
  }
  exponentialRampToValueAtTime(v: number): void {
    this.value = v;
    this.calls.push(`exp:${v}`);
  }
  cancelScheduledValues(): void {
    this.calls.push('cancel');
  }
}
class FakeNode {
  connected: unknown[] = [];
  connect(d: unknown): void {
    this.connected.push(d);
  }
  disconnect(): void {
    /* no-op */
  }
}
class FakeOsc extends FakeNode {
  type = 'sine';
  frequency = new FakeParam();
  start(): void {
    /* no-op */
  }
  stop(): void {
    /* no-op */
  }
}
class FakeGain extends FakeNode {
  gain = new FakeParam();
}
class FakePanner extends FakeNode {
  panningModel = '';
  distanceModel = '';
  refDistance = 0;
  maxDistance = 0;
  rolloffFactor = 0;
  positionX = new FakeParam();
  positionY = new FakeParam();
  positionZ = new FakeParam();
}
class FakeCompressor extends FakeNode {
  threshold = new FakeParam();
  knee = new FakeParam();
  ratio = new FakeParam();
  attack = new FakeParam();
  release = new FakeParam();
}
class FakeContext {
  state = 'running';
  currentTime = 0;
  destination: unknown = { kind: 'destination' };
  oscillators: FakeOsc[] = [];
  gains: FakeGain[] = [];
  panners: FakePanner[] = [];
  compressors: FakeCompressor[] = [];
  createDynamicsCompressor(): FakeCompressor {
    const c = new FakeCompressor();
    this.compressors.push(c);
    return c;
  }
  createOscillator(): FakeOsc {
    const o = new FakeOsc();
    this.oscillators.push(o);
    return o;
  }
  createGain(): FakeGain {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createPanner(): FakePanner {
    const p = new FakePanner();
    this.panners.push(p);
    return p;
  }
  async resume(): Promise<void> {
    this.state = 'running';
  }
  async close(): Promise<void> {
    this.state = 'closed';
  }
}
const fakeCtx = new FakeContext();

// ── Browser-global stubs (installed BEFORE requiring index.ts) ────────
function installGlobals(): void {
  const g = globalThis as Record<string, unknown>;

  g.acquireVsCodeApi = () => ({
    postMessage: (m: unknown) => {
      posted.push(m);
    },
    getState: () => undefined,
    setState: () => undefined,
  });

  const fakeSpeech = {
    speak(u: CapturedUtterance): void {
      void u; // record only — tests fire onend manually
    },
    cancel(): void {
      speechCancelled++;
    },
    getVoices: () => [],
    addEventListener: () => undefined,
  };

  const listeners = new Map<string, ((e: unknown) => void)[]>();
  g.window = {
    speechSynthesis: fakeSpeech,
    // Regular function (not arrow) — the engine does `new AudioCtx()`.
    AudioContext: function AudioContext() {
      return fakeCtx;
    },
    webkitAudioContext: undefined,
    addEventListener: (type: string, cb: (e: unknown) => void) => {
      const arr = listeners.get(type) ?? [];
      arr.push(cb);
      listeners.set(type, arr);
    },
  };

  g.document = {
    getElementById: (id: string) =>
      id === 'enable-prompt'
        ? { style: { display: 'none' }, addEventListener: () => undefined }
        : null,
    addEventListener: () => undefined,
  };

  g.SpeechSynthesisUtterance = class FakeUtterance implements CapturedUtterance {
    text: string;
    rate = 1;
    pitch = 1;
    volume = 1;
    voice: unknown;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(text: string) {
      this.text = text;
      spoken.push(this);
    }
  };

  g.__dispatchMessage = (data: unknown) => {
    const arr = listeners.get('message') ?? [];
    for (const cb of arr) cb({ data });
  };
  g.__getMessageHandler = (): ((event: { data: unknown }) => void) | undefined =>
    listeners.get('message')?.[0];
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Load a FRESH instance of the webview entry point (cache cleared). */
function loadFreshWebview(): void {
  const g = globalThis as Record<string, unknown>;
  const resolved = require.resolve('../webview/index');
  delete require.cache[resolved];
  require('../webview/index');
  messageHandler = (g.__getMessageHandler as () =>
    | ((event: { data: unknown }) => void)
    | undefined)();
}

const dispatch = (data: unknown): void => {
  messageHandler?.({ data });
};

/** A message that passes isAudioCueMessage (full shape, see types.ts). */
function makeCue(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    scopeDepth: 1,
    scopeChanged: true,
    constructFamily: 'function',
    speechText: 'Now inside the function fetchData.',
    narrate: true,
    lineNumber: 10,
    language: 'javascript',
    constructLabel: 'function',
    constructName: 'fetchData',
    nodeType: 'function_declaration',
    ...overrides,
  };
}

suite('webview: cue queueing while audio is blocked (fresh instance)', () => {
  suiteSetup(() => {
    installGlobals();
    loadFreshWebview();
  });

  test('cues before init speak nothing and queue only the LATEST', async () => {
    const before = spoken.length;
    dispatch(makeCue({ speechText: 'First cue.' }));
    dispatch(makeCue({ speechText: 'Second cue (latest).' }));
    assert.strictEqual(spoken.length, before, 'no speech while audio blocked');

    // Enable tones so the flush is observable on the graph too.
    dispatch({ type: 'set-tones', payload: 'true' });
    dispatch({ type: 'init-audio' });
    await sleep(40);

    const flushed = spoken.slice(before);
    assert.ok(
      flushed.some((u) => u.text.includes('Second cue')),
      'the latest cue must win on flush'
    );
    assert.ok(
      !flushed.some((u) => u.text.includes('First cue')),
      'a stale earlier cue must never replay'
    );
    assert.ok(
      fakeCtx.oscillators.length >= 1,
      'the flushed cue should also sound a tone'
    );
  });
});

suite('webview: full pipeline once audio is ready (fresh instance)', () => {
  suiteSetup(() => {
    loadFreshWebview(); // fresh audioReady=false → then initialize below
  });

  test('init-audio initializes the graph and reports audio-ready', async () => {
    dispatch({ type: 'init-audio' });
    await sleep(20);
    assert.ok(
      posted.some((m) => (m as { type?: string }).type === 'audio-ready'),
      'host should be told audio is ready'
    );
  });

  test('speak message speaks the humanized text through speechSynthesis', () => {
    const before = spoken.length;
    dispatch({ type: 'speak', payload: 'Declares count, set to 5.' });
    assert.ok(spoken.length > before, 'an utterance should have been spoken');
    const last = spoken[spoken.length - 1];
    assert.ok(
      last.text.toLowerCase().includes('declares count'),
      `expected narration, got: ${last.text}`
    );
    assert.strictEqual(last.rate, 1);
    assert.strictEqual(last.pitch, 1);
    assert.strictEqual(last.volume, 1);
  });

  test('audio cue after init speaks narration and builds a tone graph', () => {
    dispatch({ type: 'set-tones', payload: 'true' });
    const before = spoken.length;
    const oscBefore = fakeCtx.oscillators.length;
    dispatch(makeCue());
    assert.strictEqual(
      spoken.length,
      before + 1,
      'narrating cue should speak the GPS text'
    );
    assert.ok(
      spoken[spoken.length - 1].text.includes('fetchData'),
      'cue speech should carry the construct narration'
    );
    assert.ok(
      fakeCtx.oscillators.length > oscBefore,
      'a depth tone should hit the Web Audio graph'
    );
    assert.ok(
      fakeCtx.oscillators[fakeCtx.oscillators.length - 1].frequency.calls.length > 0,
      'oscillator frequency should be scheduled (depth → pitch)'
    );
  });

  test('set-speech-enabled false suppresses speech but not the tone', () => {
    dispatch({ type: 'set-speech-enabled', payload: 'false' });
    const before = spoken.length;
    const oscBefore = fakeCtx.oscillators.length;
    dispatch(makeCue());
    assert.strictEqual(spoken.length, before, 'speech must be suppressed');
    assert.ok(
      fakeCtx.oscillators.length > oscBefore,
      'the tone must still play (position awareness survives speech-off)'
    );
    dispatch({ type: 'set-speech-enabled', payload: 'true' });
  });

  test('read-script plays segments sequentially with depth pauses', async () => {
    dispatch({
      type: 'read-script',
      segments: [
        { text: 'First segment.', depth: 0, boundary: 'enter' },
        { text: 'Second segment.', depth: 0, boundary: 'exit' },
      ],
      intro: 'Reading file.',
    });
    await sleep(50);
    const introU = spoken.find((u) => u.text.toLowerCase().includes('reading file'));
    assert.ok(introU, 'the intro should be spoken first');

    // Walk the chain manually: each utterance's onend advances to the next
    // segment (with a depth pause in between).
    introU?.onend?.();
    await sleep(50);
    const seg1 = spoken.find((u) => u.text.toLowerCase().includes('first segment'));
    assert.ok(seg1, 'first segment should follow the intro');
    seg1?.onend?.();
    await sleep(400); // pause for depth 0 is 250ms
    assert.ok(
      spoken.some((u) => u.text.toLowerCase().includes('second segment')),
      'second segment should follow after the depth pause'
    );
  });

  test('stop-speech cancels an in-progress read script', async () => {
    dispatch({
      type: 'read-script',
      segments: [
        { text: 'Keep me.', depth: 0, boundary: 'enter' },
        { text: 'Cancel me.', depth: 0, boundary: 'exit' },
      ],
    });
    await sleep(50);
    const keeper = spoken.find((u) => u.text.toLowerCase().includes('keep me'));
    assert.ok(keeper, 'first segment should start');
    const cancelledBefore = speechCancelled;

    dispatch({ type: 'stop-speech' });
    assert.ok(speechCancelled > cancelledBefore, 'stop-speech must cancel synthesis');
    keeper?.onend?.();
    await sleep(400);
    assert.ok(
      !spoken.some((u) => u.text.toLowerCase().includes('cancel me')),
      'the remaining segments must be aborted, not replayed'
    );
  });
});
