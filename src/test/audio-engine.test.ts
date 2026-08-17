import * as assert from 'assert';
import { SpatialAudioEngine } from '../webview/audio-engine';
import type {
  AudioContextLike,
  CompressorLike,
  GainLike,
  OscillatorLike,
  PannerLike,
  AudioParamLike,
} from '../webview/audio-engine';

/**
 * Minimal fake Web Audio graph. The engine was refactored to run against
 * AudioContextLike (structural) interfaces precisely so it can be tested
 * in Node with this fake instead of needing a browser.
 */

class FakeParam implements AudioParamLike {
  value = 0;
  calls: string[] = [];
  setValueAtTime(value: number): void {
    this.value = value;
    this.calls.push(`set:${value}`);
  }
  linearRampToValueAtTime(value: number): void {
    this.value = value;
    this.calls.push(`lin:${value}`);
  }
  exponentialRampToValueAtTime(value: number): void {
    this.value = value;
    this.calls.push(`exp:${value}`);
  }
  cancelScheduledValues(): void {
    this.calls.push('cancel');
  }
}

class FakeNode {
  connected: unknown[] = [];
  disconnected = 0;
  connect(dest: unknown): void {
    this.connected.push(dest);
  }
  disconnect(): void {
    this.disconnected++;
  }
}

class FakeOsc extends FakeNode implements OscillatorLike {
  type: OscillatorType = 'sine';
  frequency = new FakeParam();
  started: number[] = [];
  stopped: number[] = [];
  onended: (() => void) | null = null;
  start(when: number): void {
    this.started.push(when);
  }
  stop(when: number): void {
    this.stopped.push(when);
  }
}

class FakeGain extends FakeNode implements GainLike {
  gain = new FakeParam();
}

class FakePanner extends FakeNode implements PannerLike {
  panningModel = '';
  distanceModel = '';
  refDistance = 0;
  maxDistance = 0;
  rolloffFactor = 0;
  positionX = new FakeParam();
  positionY = new FakeParam();
  positionZ = new FakeParam();
}

class FakeCompressor extends FakeNode implements CompressorLike {
  threshold = new FakeParam();
  knee = new FakeParam();
  ratio = new FakeParam();
  attack = new FakeParam();
  release = new FakeParam();
}

class FakeContext implements AudioContextLike {
  state = 'running';
  currentTime = 0;
  destination: unknown = { kind: 'destination' };
  compressors: FakeCompressor[] = [];
  oscillators: FakeOsc[] = [];
  gains: FakeGain[] = [];
  panners: FakePanner[] = [];
  resumed = 0;
  closed = 0;

  createDynamicsCompressor(): CompressorLike {
    const c = new FakeCompressor();
    this.compressors.push(c);
    return c;
  }
  createOscillator(): OscillatorLike {
    const o = new FakeOsc();
    this.oscillators.push(o);
    return o;
  }
  createGain(): GainLike {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createPanner(): PannerLike {
    const p = new FakePanner();
    this.panners.push(p);
    return p;
  }
  async resume(): Promise<void> {
    this.resumed++;
    this.state = 'running';
  }
  async close(): Promise<void> {
    this.closed++;
    this.state = 'closed';
  }
}

function makeEngine(ctx: FakeContext): SpatialAudioEngine {
  return new SpatialAudioEngine(
    { enabled: true, tonesEnabled: true, volume: 0.5 },
    { createContext: () => ctx }
  );
}

suite('SpatialAudioEngine (fake Web Audio graph)', () => {
  test('initialize() starts the injected context and reports ready', async () => {
    const ctx = new FakeContext();
    const engine = makeEngine(ctx);
    const ok = await engine.initialize();
    assert.ok(ok);
    assert.ok(engine.isReady);
    assert.strictEqual(engine.state, 'running');
  });

  test('initialize() reports failure when the context factory returns null', async () => {
    const engine = new SpatialAudioEngine({}, { createContext: () => null });
    const ok = await engine.initialize();
    assert.ok(!ok);
    assert.ok(!engine.isReady);
  });

  test('playCue builds a full graph through the master compressor', async () => {
    const ctx = new FakeContext();
    const engine = makeEngine(ctx);
    await engine.initialize();
    engine.playCue(1, 'function');

    assert.strictEqual(ctx.oscillators.length, 1);
    assert.strictEqual(ctx.gains.length, 1);
    assert.strictEqual(ctx.panners.length, 1);
    assert.strictEqual(ctx.compressors.length, 1);

    // Oscillator → gain → panner → compressor → destination
    const osc = ctx.oscillators[0];
    const gain = ctx.gains[0];
    const panner = ctx.panners[0];
    assert.strictEqual(osc.connected[0], gain);
    assert.strictEqual(gain.connected[0], panner);
    assert.strictEqual(panner.connected[0], ctx.compressors[0]);
    assert.strictEqual(ctx.compressors[0].connected[0], ctx.destination);
  });

  test('uses HRTF panning and pushes deeper scopes further away (Z axis)', async () => {
    const ctx = new FakeContext();
    const engine = makeEngine(ctx);
    await engine.initialize();

    engine.playCue(0, 'function');
    const pannerDepth0 = ctx.panners[0];
    assert.strictEqual(pannerDepth0.panningModel, 'HRTF');
    const z0 = Number(pannerDepth0.positionZ.calls[0].slice(4)); // 'set:-2'

    engine.playCue(5, 'class');
    const pannerDepth5 = ctx.panners[1];
    const z5 = Number(pannerDepth5.positionZ.calls[0].slice(4)); // 'set:-8'

    // Deeper scope → more negative Z (further from the listener).
    assert.ok(z5 < z0, `expected ${z5} < ${z0}`);
  });

  test('a rapid second cue aborts the first (fade + early stop, no leak)', async () => {
    const ctx = new FakeContext();
    const engine = makeEngine(ctx);
    await engine.initialize();

    engine.playCue(0, 'function');
    const first = ctx.oscillators[0];
    const firstGain = ctx.gains[0];
    assert.strictEqual(first.stopped.length, 1); // scheduled end

    // Second cue while the first is still playing (currentTime < endTime).
    engine.playCue(2, 'loop');
    // The first oscillator must have been stopped early AND its envelope
    // faded (cancelScheduledValues on the gain).
    assert.ok(first.stopped.length >= 2, 'first cue was not aborted');
    assert.ok(
      firstGain.gain.calls.includes('cancel'),
      'first envelope was not faded out'
    );
  });

  test('dispose() closes the AudioContext', async () => {
    const ctx = new FakeContext();
    const engine = makeEngine(ctx);
    await engine.initialize();
    engine.dispose();
    assert.strictEqual(ctx.closed, 1);
  });

  test('setVolume clamps the envelope peak into 0..1', async () => {
    const ctx = new FakeContext();
    const engine = makeEngine(ctx);
    await engine.initialize();
    engine.setVolume(9);
    engine.playCue(0);
    const peak = ctx.gains[0].gain.calls.find((c) => c.startsWith('lin:'));
    const value = Number((peak ?? 'lin:0').slice(4));
    assert.ok(value <= 1, `envelope peaked at ${value}`);
  });

  test('tones disabled means no nodes are created', async () => {
    const ctx = new FakeContext();
    const engine = new SpatialAudioEngine(
      { enabled: true, tonesEnabled: false },
      { createContext: () => ctx }
    );
    await engine.initialize();
    engine.playCue(0);
    assert.strictEqual(ctx.oscillators.length, 0);
    assert.strictEqual(ctx.gains.length, 0);
  });

  test('playMapTone and playBoundaryTone synthesize without throwing', async () => {
    const ctx = new FakeContext();
    const engine = makeEngine(ctx);
    await engine.initialize();
    engine.playMapTone(2, 'class');
    engine.playBoundaryTone(1);
    assert.ok(ctx.oscillators.length >= 2);
  });
});
