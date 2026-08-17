/**
 * Web Audio API DSP Engine - SpatialCode
 *
 * Runs in the hidden webview (browser context).
 * Synthesizes 3D spatial audio cues based on AST scope depth.
 *
 * Audio Mapping Schema (real 3D, HRTF binaural rendering):
 * - Scope Depth 0 (top-level): Center pan, high pitch (880 Hz), near
 * - Scope Depth 1: Slightly right pan, medium-high pitch
 * - Scope Depth 2: More right pan, medium pitch
 * - Scope Depth 3+: Increasingly right pan, lower pitch, pushed away
 *
 * Depth is mapped onto THREE axes, so the sound literally moves in space
 * as you go deeper:
 *   X axis (pan)     — deeper = further right  (PannerNode.positionX)
 *   Z axis (depth)   — deeper = further away   (PannerNode.positionZ)
 *   Pitch            — deeper = lower          (OscillatorNode.frequency)
 * The panner uses the HRTF model (head-related transfer function), which
 * binaurally renders a true 3D position — not a stereo fade. See the
 * Web Audio spec's PannerNode: 'HRTF' panningModel gives the most
 * realistic spatialization for headphones/speakers alike.
 *
 * Each cue is a short, non-intrusive tone (~150ms) with smooth attack/release
 * envelope to prevent clicks and pops.
 *
 * Memory management: Tracks the currently playing cue and aborts it if a new
 * one arrives, preventing audio node pile-up during rapid cursor movement.
 *
 * Testability: the AudioContext (and every node it creates) is behind a
 * minimal structural interface (AudioContextLike & friends) so the engine
 * runs with a fully fake Web Audio graph in Node unit tests — see
 * src/test/audio-engine.test.ts. The real browser implementation matches
 * the interface structurally, so no behavior is lost in production.
 */

/**
 * Configuration for the spatial audio mapping.
 * Maps AST scope depths to 3D audio parameters.
 */
interface AudioMappingConfig {
  /** Base frequency in Hz for depth 0 (top-level) */
  baseFrequency: number;
  /** Frequency drop per scope depth level (Hz) */
  frequencyDropPerLevel: number;
  /** Minimum frequency floor (Hz) */
  minFrequency: number;
  /** Pan position per depth level: X-axis position in 3D space */
  panXPerLevel: number;
  /** Maximum pan X position */
  maxPanX: number;
  /** How far each depth level pushes the sound away (Z axis, negative = away) */
  panZPerLevel: number;
  /** Furthest the sound is allowed to recede on the Z axis */
  minPanZ: number;
  /** Base Z position at depth 0 (slightly in front of the listener) */
  basePanZ: number;
  /** Cue duration in seconds */
  cueDuration: number;
  /** Attack time in seconds (fade-in) */
  attackTime: number;
  /** Master volume gain (0.0 to 1.0) */
  volume: number;
  /** Whether audio is enabled */
  enabled: boolean;
  /**
   * Whether tone beeps are enabled. Off by default — many users find
   * constant beeping annoying; narration carries the structure instead.
   */
  tonesEnabled: boolean;
}

const DEFAULT_CONFIG: AudioMappingConfig = {
  baseFrequency: 880,       // A5 - bright, clear tone for top-level
  frequencyDropPerLevel: 150, // Drop 150 Hz per depth level
  minFrequency: 220,        // A3 - lowest usable tone
  panXPerLevel: 1.5,        // Move 1.5 units right per depth level
  maxPanX: 6.0,             // Max pan position (don't go too far)
  panZPerLevel: 1.2,        // Each depth level recedes 1.2 units on Z
  minPanZ: -10,             // Don't push the sound past the back wall
  basePanZ: -2,             // Depth 0 sits slightly in front of the listener
  cueDuration: 0.15,        // 150ms - short, non-intrusive
  attackTime: 0.02,         // 20ms fade-in
  volume: 0.5,              // 50% master volume (was 30% — increased for audibility)
  enabled: true,
  tonesEnabled: false,      // beeps off by default — narration-first design
};

// ───────────────────────────────────────────────────────────────────────────
//  Minimal structural Web Audio interfaces.
//  The real browser nodes satisfy these structurally; tests inject fakes.
// ───────────────────────────────────────────────────────────────────────────

/** The tiny slice of AudioParam used by the engine. */
export interface AudioParamLike {
  value: number;
  setValueAtTime(value: number, startTime: number): void;
  linearRampToValueAtTime(value: number, endTime: number): void;
  exponentialRampToValueAtTime(value: number, endTime: number): void;
  cancelScheduledValues(startTime: number): void;
}

/** The tiny slice of AudioNode used by the engine. */
export interface AudioNodeLike {
  connect(destinationNode: unknown): void;
  disconnect(): void;
}

export interface OscillatorLike extends AudioNodeLike {
  type: OscillatorType;
  frequency: AudioParamLike;
  start(when: number): void;
  stop(when: number): void;
  onended: (() => void) | null;
}

export interface GainLike extends AudioNodeLike {
  gain: AudioParamLike;
}

export interface PannerLike extends AudioNodeLike {
  panningModel: string;
  distanceModel: string;
  refDistance: number;
  maxDistance: number;
  rolloffFactor: number;
  positionX: AudioParamLike;
  positionY: AudioParamLike;
  positionZ: AudioParamLike;
}

export interface CompressorLike extends AudioNodeLike {
  threshold: AudioParamLike;
  knee: AudioParamLike;
  ratio: AudioParamLike;
  attack: AudioParamLike;
  release: AudioParamLike;
}

export interface AudioContextLike {
  readonly state: string;
  readonly currentTime: number;
  readonly destination: unknown;
  createDynamicsCompressor(): CompressorLike;
  createOscillator(): OscillatorLike;
  createGain(): GainLike;
  createPanner(): PannerLike;
  resume(): Promise<void>;
  close(): Promise<void>;
}

/** Options for the engine — mainly for tests (inject a fake graph). */
export interface SpatialAudioEngineOptions {
  /** Injectable AudioContext factory. Defaults to window.AudioContext. */
  createContext?: () => AudioContextLike | null;
}

/**
 * Tracks a currently-playing audio cue so it can be aborted if a new
 * cue arrives before the old one finishes.
 */
interface ActiveCue {
  oscillator: OscillatorLike;
  envelope: GainLike;
  panner: PannerLike;
  endTime: number;
}

/**
 * Spatial audio engine that uses Web Audio API to play 3D audio cues.
 * Handles AudioContext lifecycle, autoplay restrictions, and tone synthesis.
 */
export class SpatialAudioEngine {
  private audioCtx: AudioContextLike | null = null;
  private config: AudioMappingConfig;
  private isInitialized = false;
  private activeCue: ActiveCue | null = null;
  /**
   * Master output bus. A DynamicsCompressorNode sits between every tone
   * and the destination so overlapping cues (rapid cursor movement, map
   * flyovers, boundary beacons) are dynamically leveled instead of
   * clipping — the single biggest source of harshness in a beeping UI.
   */
  private master: CompressorLike | null = null;
  private readonly options: SpatialAudioEngineOptions;

  constructor(
    config?: Partial<AudioMappingConfig>,
    options?: SpatialAudioEngineOptions
  ) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.options = options ?? {};
  }

  /**
   * Initialize the AudioContext.
   * Must be called from a user gesture to satisfy browser autoplay policies.
   * Returns true if the context was successfully created/resumed.
   */
  async initialize(): Promise<boolean> {
    try {
      if (!this.audioCtx) {
        // Use the injected factory (tests) or the browser's AudioContext.
        // Support both the standard and webkit-prefixed constructors.
        const createContext =
          this.options.createContext ??
          ((): AudioContextLike | null => {
            const AudioCtx =
              window.AudioContext ??
              (window as unknown as { webkitAudioContext?: typeof AudioContext })
                .webkitAudioContext;
            if (!AudioCtx) {
              console.error('[SpatialCode-Audio] ❌ Web Audio API not supported');
              return null;
            }
            // Single, documented boundary cast: the real AudioContext and
            // its nodes satisfy every member of the structural interfaces
            // at runtime, but lib.dom types them with extra params (e.g.
            // onended receives an Event) that strictFunctionTypes rejects
            // statically. One cast here beats a fake-typed engine.
            return new AudioCtx() as unknown as AudioContextLike;
          });
        const ctx = createContext();
        if (!ctx) {
          this.isInitialized = false;
          return false;
        }
        this.audioCtx = ctx;

        // Build the master bus: every cue routes through a compressor so
        // overlapping tones never exceed the destination cleanly.
        const compressor = this.audioCtx.createDynamicsCompressor();
        compressor.threshold.value = -18;
        compressor.knee.value = 24;
        compressor.ratio.value = 12;
        compressor.attack.value = 0.002;
        compressor.release.value = 0.15;
        compressor.connect(this.audioCtx.destination);
        this.master = compressor;
      }

      if (this.audioCtx.state === 'suspended') {
        // resume() can reject or never settle while the autoplay policy blocks
        // audio (no user gesture yet). Race it against a timeout so we never
        // hang here; the extension host retries on every cursor move, and the
        // user can click "Enable Audio" in the panel to grant the gesture.
        // Swallow late rejections from resume() (autoplay blocks are common) —
        // if the timeout wins the race, this promise stays pending and could
        // reject afterwards, which would otherwise be an unhandled rejection.
        const resumePromise = this.audioCtx.resume().catch(() => {});
        const timeoutPromise = new Promise<void>((resolve) => {
          setTimeout(resolve, 500);
        });
        await Promise.race([resumePromise, timeoutPromise]);
      }

      this.isInitialized = this.audioCtx.state === 'running';
      console.log(
        '[SpatialCode-Audio] ✅ Engine initialized, state:',
        this.audioCtx.state
      );
      return this.isInitialized;
    } catch (error) {
      console.error('[SpatialCode-Audio] ❌ Failed to initialize:', error);
      this.isInitialized = false;
      return false;
    }
  }

  /**
   * Resume a suspended AudioContext (e.g., after autoplay block).
   */
  async resume(): Promise<boolean> {
    if (!this.audioCtx) return false;
    try {
      await this.audioCtx.resume();
      return this.audioCtx.state === 'running';
    } catch {
      return false;
    }
  }

  /**
   * Check if the audio context is ready to play sounds.
   */
  get isReady(): boolean {
    return this.isInitialized && this.audioCtx?.state === 'running';
  }

  /**
   * Get the current AudioContext state.
   */
  get state(): string {
    return this.audioCtx?.state ?? 'uninitialized';
  }

  /**
   * Get whether the engine has been initialized.
   */
  get initialized(): boolean {
    return this.isInitialized;
  }

  /**
   * Calculate the frequency for a given scope depth.
   * Deeper scopes = lower frequency.
   */
  private frequencyForDepth(depth: number): number {
    const freq =
      this.config.baseFrequency - depth * this.config.frequencyDropPerLevel;
    return Math.max(this.config.minFrequency, freq);
  }

  /**
   * Calculate the 3D pan X position for a given scope depth.
   * Deeper scopes = further right.
   */
  private panXForDepth(depth: number): number {
    const x = depth * this.config.panXPerLevel;
    return Math.min(this.config.maxPanX, x);
  }

  /**
   * Calculate the 3D Z position for a given scope depth.
   * Deeper scopes = pushed further away from the listener.
   * (HRTF renders this as true distance, not just volume.)
   */
  private panZForDepth(depth: number): number {
    const z = this.config.basePanZ - depth * this.config.panZPerLevel;
    return Math.max(this.config.minPanZ, z);
  }

  /**
   * Get the waveform type for a given depth.
   * Deeper scopes use warmer waveforms (sine -> triangle -> sawtooth)
   * to create textural distinction.
   */
  private waveformForDepth(depth: number): OscillatorType {
    if (depth <= 1) return 'sine';       // Clean, pure tone
    if (depth <= 3) return 'triangle';   // Warmer, slightly present
    return 'sawtooth';                   // Brighter, more textural
  }

  /**
   * Get the waveform for a construct family. This gives each construct a
   * distinctive "voice" so the listener can identify WHAT they're in:
   *   function    -> triangle (warm, rounded)
   *   class       -> sawtooth (bright, structured)
   *   loop        -> square   (repetitive, mechanical)
   *   conditional -> sine     (clean, simple)
   *   block       -> triangle (soft)
   *   other       -> depth-based fallback
   */
  private waveformForConstruct(
    family: string | undefined,
    depth: number
  ): OscillatorType {
    switch (family) {
      case 'function':
        return 'triangle';
      case 'class':
        return 'sawtooth';
      case 'loop':
        return 'square';
      case 'conditional':
        return 'sine';
      case 'block':
        return 'triangle';
      default:
        return this.waveformForDepth(depth);
    }
  }

  /**
   * Small pitch offset per construct family so functions sound slightly
   * higher than blocks, loops lower, etc. — an extra audible cue on top
   * of the depth-based pitch.
   */
  private frequencyOffsetForConstruct(family: string | undefined): number {
    switch (family) {
      case 'function':
        return 40;
      case 'class':
        return -20;
      case 'loop':
        return -60;
      case 'conditional':
        return 20;
      case 'block':
        return 0;
      default:
        return 0;
    }
  }

  /**
   * The node every cue connects to: the master compressor when present,
   * otherwise the raw destination.
   */
  private outputNode(): unknown {
    return this.master ?? this.audioCtx!.destination;
  }

  /**
   * Abort any currently playing cue by rapidly fading it out.
   * This prevents audio node pile-up during rapid cursor movement.
   */
  private abortCurrentCue(): void {
    if (!this.activeCue) return;

    const now = this.audioCtx!.currentTime;
    const { oscillator, envelope, panner, endTime } = this.activeCue;

    // If the cue has already finished, just clean up
    if (now >= endTime) {
      this.cleanupCueNodes(oscillator, envelope, panner);
      this.activeCue = null;
      return;
    }

    // Rapidly fade out the remaining cue
    try {
      envelope.gain.cancelScheduledValues(now);
      // Guard: exponential ramps cannot start from zero (they throw a
      // RangeError), and a cue aborted before its attack finished may sit
      // at gain 0 — clamp to a floor first.
      const currentGain = Math.max(envelope.gain.value, 0.0001);
      envelope.gain.setValueAtTime(currentGain, now);
      envelope.gain.exponentialRampToValueAtTime(0.0001, now + 0.01);
    } catch {
      // Ignore errors during abort (nodes may already be stopped)
    }

    // Schedule early stop
    try {
      oscillator.stop(now + 0.015);
    } catch {
      // Oscillator may already have been stopped
    }

    // Schedule cleanup after the fade-out
    setTimeout(() => {
      this.cleanupCueNodes(oscillator, envelope, panner);
    }, 20);

    this.activeCue = null;
  }

  /**
   * Disconnect audio nodes for garbage collection.
   */
  private cleanupCueNodes(
    oscillator: OscillatorLike,
    envelope: GainLike,
    panner: PannerLike
  ): void {
    try {
      oscillator.disconnect();
      envelope.disconnect();
      panner.disconnect();
    } catch {
      // Ignore disconnect errors
    }
  }

  /**
   * Play a spatial audio cue for the given scope depth and construct.
   *
   * Aborts any previous cue that's still playing to avoid overlapping
   * tones during rapid cursor movement.
   *
   * @param scopeDepth - The AST scope depth (0 = top-level)
   * @param scopeChanged - Whether the depth changed from the last cue
   * @param constructFamily - Construct family for timbre (function/class/loop/...)
   */
  playCue(scopeDepth: number, constructFamily?: string): void {
    if (!this.config.enabled) {
      console.log('[SpatialCode-Audio] Cue suppressed: audio disabled');
      return;
    }
    if (!this.config.tonesEnabled) {
      // Tones off: skip the beep entirely (narration still plays via speech)
      return;
    }
    if (!this.isReady) {
      console.log('[SpatialCode-Audio] Cue queued: audio not ready (state:', this.audioCtx?.state ?? 'null', ')');
      return;
    }

    // Abort any currently playing cue to prevent overlapping
    this.abortCurrentCue();

    const now = this.audioCtx!.currentTime;
    const duration = this.config.cueDuration;

    // ── 1. Oscillator: generates the tone ─────────────────────────────
    const osc = this.audioCtx!.createOscillator();
    osc.type = this.waveformForConstruct(constructFamily, scopeDepth);
    const baseFreq = this.frequencyForDepth(scopeDepth);
    const freq = Math.max(
      this.config.minFrequency,
      baseFreq + this.frequencyOffsetForConstruct(constructFamily)
    );
    osc.frequency.setValueAtTime(freq, now);

    // ── 2. Gain envelope: shapes the tone to avoid clicks/pops ────────
    const envelope = this.audioCtx!.createGain();
    envelope.gain.setValueAtTime(0, now);

    // Attack: ramp up smoothly. Clamp to a floor so a zero-volume config
    // (or a rapid abort right at the attack start) can't throw a RangeError
    // from the exponential release ramp.
    const level = Math.max(this.config.volume, 0.0001);
    const attackTime = this.config.attackTime;
    envelope.gain.linearRampToValueAtTime(level, now + attackTime);

    // Release: sustain briefly, then fade out
    const releaseStart = now + duration - 0.01;
    envelope.gain.setValueAtTime(level, releaseStart);
    envelope.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    // ── 3. Panner: positions the sound in 3D space ────────────────────
    const panner = this.audioCtx!.createPanner();
    // HRTF = true binaural 3D rendering (not a stereo fade). Combined with
    // the depth-mapped X/Z position, deeper code genuinely sounds further
    // away and to the right.
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'linear';
    panner.refDistance = 1;
    panner.maxDistance = 20;
    panner.rolloffFactor = 1;

    // Set 3D position based on scope depth: rightward AND receding.
    const panX = this.panXForDepth(scopeDepth);
    panner.positionX.setValueAtTime(panX, now);
    panner.positionY.setValueAtTime(0, now);       // Ear level
    panner.positionZ.setValueAtTime(this.panZForDepth(scopeDepth), now);

    // ── 4. Connect the graph (through the master compressor bus) ──────
    osc.connect(envelope);
    envelope.connect(panner);
    panner.connect(this.outputNode());

    // ── 5. Track as active cue ────────────────────────────────────────
    const endTime = now + duration + 0.01;
    this.activeCue = { oscillator: osc, envelope, panner, endTime };

    // ── 6. Schedule start/stop ────────────────────────────────────────
    osc.start(now);
    osc.stop(endTime);

    // Clean up nodes after playback completes
    osc.onended = () => {
      if (this.activeCue?.oscillator === osc) {
        this.activeCue = null;
      }
      this.cleanupCueNodes(osc, envelope, panner);
    };
  }

  /**
   * Play a single tone with explicit frequency, pan, and waveform.
   * Used by the audio-map flyover and read-script boundary beacons.
   * Aborts any currently playing cue to avoid overlap.
   */
  playTone(
    frequency: number,
    panX: number,
    type: OscillatorType = 'sine',
    durationSec: number = this.config.cueDuration,
    volume: number = this.config.volume,
    panZ: number = this.config.basePanZ
  ): void {
    if (!this.config.enabled) return;
    if (!this.config.tonesEnabled) return;
    if (!this.isReady) return;

    this.abortCurrentCue();

    const now = this.audioCtx!.currentTime;

    // 1. Oscillator
    const osc = this.audioCtx!.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(
      Math.max(this.config.minFrequency, frequency),
      now
    );

    // 2. Gain envelope
    const envelope = this.audioCtx!.createGain();
    envelope.gain.setValueAtTime(0, now);
    const attackTime = this.config.attackTime;
    // Clamp to a floor: a zero volume would make the exponential release
    // ramp below throw a RangeError (ramps cannot start at zero).
    const level = Math.max(volume, 0.0001);
    envelope.gain.linearRampToValueAtTime(level, now + attackTime);
    const releaseStart = now + durationSec - 0.01;
    envelope.gain.setValueAtTime(level, releaseStart);
    envelope.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    // 3. Panner (HRTF for true 3D positioning)
    const panner = this.audioCtx!.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'linear';
    panner.refDistance = 1;
    panner.maxDistance = 20;
    panner.rolloffFactor = 1;
    panner.positionX.setValueAtTime(panX, now);
    panner.positionY.setValueAtTime(0, now);
    panner.positionZ.setValueAtTime(panZ, now);

    // 4. Connect
    osc.connect(envelope);
    envelope.connect(panner);
    panner.connect(this.outputNode());

    // 5. Track + schedule
    const endTime = now + durationSec + 0.01;
    this.activeCue = { oscillator: osc, envelope, panner, endTime };
    osc.start(now);
    osc.stop(endTime);
    osc.onended = () => {
      if (this.activeCue?.oscillator === osc) {
        this.activeCue = null;
      }
      this.cleanupCueNodes(osc, envelope, panner);
    };
  }

  /**
   * Play the tone for one audio-map entry: frequency + pan from the
   * entry's depth, waveform from its construct family. A short blip
   * that lets the listener "feel" where a definition sits in space.
   */
  playMapTone(depth: number, family?: string): void {
    const freq =
      this.frequencyForDepth(depth) + this.frequencyOffsetForConstruct(family);
    this.playTone(
      freq,
      this.panXForDepth(depth),
      this.waveformForConstruct(family, depth),
      0.16,
      this.config.volume,
      this.panZForDepth(depth)
    );
  }

  /**
   * Play a quiet boundary beacon for "begin/end" markers while reading
   * a function aloud — a soft tick that marks the edges of a block.
   */
  playBoundaryTone(depth: number): void {
    this.playTone(
      1600,
      Math.min(2, depth * 0.5),
      'triangle',
      0.08,
      0.18,
      this.panZForDepth(depth)
    );
  }

  /**
   * Update the configuration at runtime.
   */
  updateConfig(config: Partial<AudioMappingConfig>): void {
    this.config = { ...this.config, ...config };
  }

  /**
   * Enable or disable audio.
   */
  setEnabled(enabled: boolean): void {
    this.config.enabled = enabled;
  }

  /**
   * Set the master volume.
   */
  setVolume(volume: number): void {
    this.config.volume = Math.max(0, Math.min(1, volume));
  }

  /**
   * Enable or disable tone beeps. When disabled, narration still works
   * (speech is independent of the AudioContext) but no tones are played.
   */
  setTonesEnabled(enabled: boolean): void {
    this.config.tonesEnabled = enabled;
  }

  /**
   * Clean up the audio context and release resources.
   */
  dispose(): void {
    this.abortCurrentCue();
    if (this.master) {
      try {
        this.master.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      this.master = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.isInitialized = false;
  }
}
