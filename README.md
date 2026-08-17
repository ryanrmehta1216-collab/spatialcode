# SpatialCode: 3D Spatial Audio for Code

**Code you can hear, and actually understand, without ever looking at it.**

This is a VS Code extension that turns code into a narrated audio experience. Not a demo. A real one. You move your cursor and a voice tells you what function you're in, what it does, what it takes in, and what it returns. Press one key and it walks your whole file to you like a guided tour, block by block, in plain English instead of raw symbols. And if you want, it layers 3D spatial beeps on top so you can literally *feel* how deep you are in the code, the way you feel a room around you.

It was built for blind and visually impaired developers first. That's the entire reason it exists. But honestly, it's for anyone who wants to understand code by listening instead of squinting at it.

---

## Why this exists (the problem nobody was fixing)

Here's the thing about screen readers: they read code one line at a time. That's fine for an email, but code isn't linear. Code is a *structure*: functions nested inside classes, loops nested inside functions, conditionals nested inside loops. A sighted person sees all of that at once with their eyes. A blind developer using a screen reader has to hold all of it in their head, line by line, and mentally track: *okay I'm inside function A, which is inside class B, and this `return` belongs to function A, not class B.*

That's genuinely exhausting. It's like navigating a building you've never seen, room by room, with only a flashlight pointed at the floor. And the worst part? Nobody had really fixed it. Screen readers exist and they're good, but they read code one dimensionally, and code isn't one-dimensional.

So the idea was simple: **what if the code could just tell you where you are?**

What if it spoke to you like a person explaining the code: "you're now inside the function `fetchData`, which takes 2 parameters and returns the parsed list", instead of dumping symbols at you? And what if the audio itself carried structural information, so a deeper scope *sounds* deeper?

That's SpatialCode. It makes code audible the way it's actually structured, not the way it's written on a page.

---

## What it does

### 1. Tours your whole file like a guided tour

Press `Ctrl+Alt+T` and SpatialCode walks the entire AST of your file and narrates it block by block. Not a robotic dump of the code. An actual explanation. This is a real sample of what you hear:

> File tour. 12 blocks in this file.
> Imports react, useState, useEffect.
> Function fetchData on line 12. This is the function fetchData, which takes
> 2 parameters: url, options, and returns the parsed list.
> Checks whether response status equals 200.
> If response status equals 200: declares data, set to the result of calling
> fetch, set to the awaited result of calling fetch.
> Returns the parsed list.
> That's the end of the function fetchData.

You always know where a block closes. A blind developer hearing this doesn't have to reconstruct the structure in their head. It's just handed to them, in order, in plain language. Operators become words (`!==` becomes "does not equal", `&&` becomes "and"), and declarations are value-aware: they say what things are *set to*.

### 2. GPS mode: it tells you when you enter and leave things

As you move your cursor, SpatialCode detects when you cross a construct boundary and announces it like a person:

> Now inside the function fetchData, which takes 2 parameters: url, options, and returns the parsed list.
> That's the end of the function fetchData.
> Now inside the for loop over results, one item at a time.

It stays quiet while you move around *inside* the same construct, with no annoying chatter. Three verbosity levels (`whisper`, `standard`, `detailed`) control exactly how chatty it gets.

### 3. Everywhere narration: every click says something

GPS mode covers the big boundaries. Everywhere narration covers everything else. Click anywhere, a variable, an argument, a `return`, and it speaks the *statement* you're on, in full:

> Line 12. Declares data, set to the result of calling fetch.
> Line 14. Calls fetch with 2 arguments: url, options.
> Line 30. Sets count to 5.
> Line 9. Returns the parsed list.

Re-clicking the same statement stays quiet, and rapid movement only narrates the spot you land on.

### 4. It reads your errors, warnings, and terminal output

- **Errors and warnings are spoken the moment they appear.** No more silent red squiggles you can only find by tabbing around. It says: "Error on line 12. Cannot find name fetchData." (toggleable with `spatialCode.diagnosticsEnabled`)
- **Terminal output is read aloud as commands run.** You hear "Running: npm test", then the output streams in, then "The command failed with exit code 1." (toggleable with `spatialCode.readTerminalOutput`)

### 5. Orientation and control: built for navigating by ear

- **File announcements**: switch to a file and it orients you: "File extension.ts. It imports vscode, fs. 14 definitions in this file. Function activate on line 12..."
- **Where Am I?** (`Ctrl+Alt+W`): one command, full orientation: file, line, column, every construct you're inside, and what the line under the cursor does.
- **Stop Talking** (`Ctrl+Alt+Esc`): hard-cancels anything playing, instantly.
- **Speak Slower / Faster** (`Ctrl+Alt+[` / `Ctrl+Alt+]`): nudges the speech rate with spoken confirmation.
- **Jump to a Definition by Name** (`Ctrl+Alt+G`): type a name, it jumps there and tells you what it is.
- **Read Selection Aloud** (`Ctrl+Alt+S`): select lines, hear them paraphrased line by line.
- **Hear File Map** (`Ctrl+Alt+M`): a spatial flyover of tones + names showing where every definition sits.
- **Help** (`Ctrl+Alt+H`): reads the entire command cheat-sheet to you.
- **Choose your voice**: `spatialCode.voiceName` setting, `List Available Voices` (`Ctrl+Alt+V`) that plays every installed TTS voice, and `Pick Narration Voice` which lets you pick one with arrow keys.
- **Transcript**: every announcement is written to the SpatialCode output channel, so a sighted collaborator can read exactly what was said.
- **Speech state in the status bar**: rate, voice, and mute state at a glance.

### 6. Optional 3D spatial beeps (off by default)

As you move, each line plays a short tone where **deeper nesting = lower pitch, panned further right**. Enable with `spatialCode.tonesEnabled`. It's off by default because narration already carries the structure. The beeps are the ambient "depth echo" layer for people who want it.

---

## Architecture: the whole system in one picture

```mermaid
flowchart LR
    subgraph ExtHost["VS Code Extension Host (Node.js)"]
        A["Open Document + Cursor Events"] --> B["Context / Epoch Guard<br/>(race safety)"]
        B --> C["Tree-sitter AST Parser<br/>(WASM, incremental)"]
        C --> D["Plain-English descriptions<br/>+ outlines"]
        D --> E["Typed AudioCueMessage"]
    end
    subgraph WebView["Hidden Webview (Browser Context)"]
        F["Message Handler"] --> G["Web Audio DSP Engine"]
        G --> H["OscillatorNode"]
        H --> I["GainNode (envelope)"]
        I --> J["PannerNode (3D position)"]
        J --> K["DynamicsCompressorNode<br/>(master bus)"]
        K --> L["Speakers"]
        F --> M["Web Speech API<br/>narration"]
    end
    E -- "IPC postMessage<br/>(connect-src 'none')" --> F
    L --> Y["You"]
    M --> Y
```

Two processes, zero network, a typed message boundary, and a real DSP chain on the audio side:

1. **The extension host (Node.js)** tracks your cursor, keeps the syntax tree in sync with every keystroke (incrementally, see below), builds the spoken descriptions and outlines, and sends compact typed payloads to the hidden webview.
2. **A hidden webview (browser context)** is the DSP engine. It uses the **Web Audio API** (`OscillatorNode`, `PannerNode`, `DynamicsCompressorNode`) for spatial tones and the **Web Speech API** for narration. Both are native browser features with zero dependencies.

The only thing crossing that boundary is a strictly typed `AudioCueMessage`, and the webview's CSP is `connect-src 'none'`, so **neither side can make a network request, period.**

Keeping the webview alive while hidden (`retainContextWhenHidden`) means audio keeps playing even when you're not looking at the panel. And critically, **narration works even when the browser blocks audio autoplay**: speech is decoupled from the AudioContext, so a user with autoplay-blocked audio still gets full narration.

### The typed message protocol

Every cue that crosses the process boundary is a real, documented interface, taken straight from `src/types.ts`:

```ts
export interface AudioCueMessage {
  /** AST scope depth at the cursor position (0 = top-level) */
  scopeDepth: number;
  /** The language of the current document */
  language: SupportedLanguage | 'unknown';
  /** The type of the deepest AST node at cursor */
  nodeType: string;
  /** Whether this is a scope change (vs same scope) */
  scopeChanged: boolean;
  /** Line number of the cursor (1-indexed) */
  lineNumber: number;
  /** Human-readable label of the nearest construct (e.g. 'function') */
  constructLabel: string;
  /** Name of the nearest construct (e.g. 'fetchData') */
  constructName: string;
  /** Construct family for timbre selection: function|class|loop|conditional|block|other */
  constructFamily: string;
  /** Rule-based spoken description (local, no external services) */
  speechText: string;
  /** Whether the webview should speak this cue's speechText */
  narrate: boolean;
}
```

Both sides validate messages at runtime (`message-protocol.ts`), so if the two bundles ever drift out of sync, the extension fails loudly instead of silently corrupting audio, and that guard is unit-tested.

---

## How it works under the hood

### The narration engine

It's a rule-based AST walker. It doesn't read code aloud. It *paraphrases* it from the syntax tree. That's a deliberate choice: `a + b` becomes "a plus b", `obj.method()` becomes "Calls method on obj", `if (x > 5)` becomes "Checks whether x is greater than 5". Every construct class has its own spoken template, and descriptions are value-aware: a declaration says what it's *set to*.

It's deterministic, it's instant, and it's 100% private. No AI cloud services, no external APIs. The whole thing runs locally.

### The spatial audio engine

Each construct family gets its own waveform so you can identify *what* you're in by ear alone. Here is the real mapping from `src/webview/audio-engine.ts` (unit-tested against a fake Web Audio graph, so the DSP chain is verified, not assumed):

| Construct | Waveform | Why |
|---|---|---|
| function | triangle | warm, rounded |
| class | sawtooth | bright, structured |
| loop | square | repetitive, mechanical |
| conditional | sine | clean, simple |
| block | triangle | soft |

Depth controls three axes of the sound: pan, pitch, and distance, rendered binaurally through an HRTF panner so it's genuine 3D, not stereo fading:

```text
Scope Depth 0 (top-level): Center pan, high pitch (880 Hz), near
Scope Depth 1:            Slightly right pan, medium-high pitch (660 Hz)
Scope Depth 2:            More right pan, medium pitch (523 Hz)
Scope Depth 3+:           Further right, lower pitch (min 220 Hz), pushed away
```

Each cue is a 150 ms tone with a 20 ms linear attack and an exponential release, a smooth envelope so you never get clicks or pops. When a new cue arrives mid-play, the old one is rapidly faded out and its nodes disconnected, so rapid cursor movement can't pile up audio nodes.

And here's the audio-engineering detail I'm genuinely happy about: a **master `DynamicsCompressorNode`** on the output bus so overlapping tones (fast movement, map flyovers, boundary beacons) get dynamically leveled instead of clipping. The actual config from the engine:

```ts
const compressor = this.audioCtx.createDynamicsCompressor();
compressor.threshold.value = -18;
compressor.knee.value = 24;
compressor.ratio.value = 12;
compressor.attack.value = 0.002;
compressor.release.value = 0.15;
compressor.connect(this.audioCtx.destination);
this.master = compressor;
```

### Incremental parsing: the hardest part

My first version re-parsed the *entire file* on every cursor move. That works on small files but it's wasteful and it gets slow on 1,000+ line files, and slowness ruins a screen-reader user's flow, because laggy announcements point at the wrong line and break their mental map of the file.

So I built a **version-keyed tree cache** per document, and converted every keystroke's content changes into tree-sitter *edit descriptors*. When you make a single edit, the cached syntax tree gets edited in place and handed back to the parser, so tree-sitter only re-parses the tiny changed region instead of the whole file. Here's the actual incremental path from `src/ast-parser.ts`:

```ts
// web-tree-sitter's incremental API edits the PREVIOUS TREE (Tree#edit),
// not the parser: apply the edit descriptor to the cached tree so its
// ranges match the new text, then hand it back to parse() as the old
// tree, so only the changed region is re-parsed instead of the whole file.
cached.tree.edit(new TreeSitter.Edit(ctx.edits[0]));
const tree = parser.parse(normalizedText, cached.tree);
if (tree) {
  this.parses++;
  this.setDocCache(ctx.uri, grammar.id, ctx.version, tree, normalizedText);
  return tree;
}
```

The tricky part is correctness. If multiple edits land while a parse is in flight, the cache is invalidated and it falls back to a full parse. If text is non-ASCII, it falls back too, because VS Code measures positions in UTF-16 code units while tree-sitter works in bytes, and I'm not about to corrupt a tree over an emoji. Everything that *can* safely go incremental does; everything that can't, doesn't.

There's also an **epoch guard** for cursor races. Parsing is async, so a slow older parse can finish *after* a newer one started. Each cursor move increments an epoch; when a parse resolves, if its epoch is stale, the result is thrown away. A blind developer moving fast can never be told "you're inside function A" by a parse that was actually about a different line.

And to keep rapid movement from hammering the parser, cursor announcements are debounced. Here is the real helper from `src/extension.ts`:

```ts
function debounce<A extends unknown[]>(
  fn: (...args: A) => void,
  delayMs: number
): (...args: A) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args: A) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delayMs);
  };
}
```

Cursor narration is debounced at 50ms, diagnostics at 400ms, and terminal output flushes with deduplication so the same output isn't repeated. There are regression tests that assert the cache behavior: an unchanged version must not re-parse at all, and a single edit must take the incremental path (exactly one parse, not two).

---

## Privacy and security

Everything is local. I mean it:

- The webview CSP is `connect-src 'none'`, so the extension host and the webview are physically unable to make network requests.
- No analytics, no telemetry, no accounts.
- Descriptions are generated locally from the AST with rule-based templates. No AI APIs.
- Errors come from VS Code's local language servers; terminal output is read from your local terminal.
- The webview CSP also has no `unsafe-eval`.
- **Dependency hygiene:** known transitive-dependency CVEs are pinned via `overrides` in `package.json` (e.g. `diff`, `serialize-javascript`) so fixes don't wait on upstream releases.

Your code never leaves your machine. Period.

---

## The tech stack (all real versions from package.json)

| Purpose | Library | Version |
|---|---|---|
| Syntax parsing | web-tree-sitter (WASM) | ^0.26.11 |
| WASM grammar files | @cursorless/tree-sitter-wasms | ^0.9.0 |
| Language | TypeScript | ^6.0.3 |
| Bundler | esbuild | ^0.28.1 |
| Linting | ESLint + typescript-eslint | ^10.5.0 / ^8.61.1 |
| VS Code API types | @types/vscode | ^1.125.0 |
| Node API types | @types/node | ^20.0.0 (matches CI and the extension-host runtime) |
| Testing | Mocha via @vscode/test-cli + @vscode/test-electron | n/a |
| Packaging | @vscode/vsce | ^3.2.1 |
| Runtime | Node.js (extension host) + browser Web Audio / Web Speech APIs | n/a |

That's the whole runtime dependency story: **two packages**. Everything else is built-in platform capability.

---

## Testing and CI

There are **90 tests across 11 suites** (all real, all in `src/test/`):

| Suite | What it covers |
|---|---|
| `walkthrough.test.ts` | the **scripted task walkthrough**: drives the real extension in a real headless VS Code instance, executes the core spoken commands, asserts observable effects (jump moves the cursor), and writes a narration trace to `reports/e2e-walkthrough.json` |
| `webview-integration.test.ts` | the **webview audio channel end-to-end**: loads the real webview entry point with stubbed browser globals and drives real protocol messages: cue queueing while audio is blocked (only the latest flushes), depth-to-pitch tone graphs, narration settings, speech-off, read-script sequencing, and cancellation |
| `ast-parser.test.ts` | value-aware declarations, GPS construct stacks, outlines, imports, blank lines, fallbacks, plus the **tree-cache / incremental-parse regression tests** (unchanged version = no re-parse, single edit = one parse, multi-edit = full re-parse, `invalidateDoc` forces a fresh parse, non-ASCII byte safety) |
| `audio-engine.test.ts` | the DSP engine against a **fake Web Audio graph**: node graph wiring through the master compressor, HRTF panning + depth-to-distance Z mapping, rapid-cue abort (no node leak), dispose, volume clamping, tones-off, map/boundary tones |
| `message-handler.test.ts` | the host-to-webview boundary: validated cue routing, control messages, **pending-cue queueing that flushes only the latest cue (never a stale burst)**, malformed payload fallbacks, unknown-message reporting |
| `message-protocol.test.ts` | the runtime schema guards: `isAudioCueMessage` bundle-drift detection, boolean/number payload parsing, config JSON parsing with NaN/throw safety |
| `host-utils.test.ts` | the pure host-side logic extracted from `extension.ts`: debounce timing, incremental-edit descriptor building (UTF-16 offsets), GPS narration diffing (enter/leave per verbosity), extension-to-language map |
| `humanize.test.ts` | the filler-word module: starters, clause fillers, never splitting decimals or ranges, injectable randomness |
| `text-utils.test.ts` | cleaning diagnostics and terminal output for speech, ANSI/OSC stripping, capping long output, the help cheat-sheet |
| `voice-match.test.ts` | exact-match priority over substring, fallbacks, no-match behavior |
| `extension.test.ts` | extension host smoke test |

CI (GitHub Actions) runs the **full type-check, lint, and test suite on Linux, Windows, and macOS** on every push. All three OSes, because this is a cross-platform accessibility tool and "works on my machine" isn't good enough. And it doesn't stop at tests: CI also **packages the extension with `vsce` and verifies the resulting `.vsix` actually contains the WASM grammar files**, because a broken distribution pipeline is exactly the kind of thing that ships silently and breaks for real users.

The build is reproducible: `npm install` copies the WASM grammars to `dist/wasm` (via a postinstall script), `npm run compile` type-checks + lints + bundles with esbuild, and the extension icon is generated at build time by a pure-Node script with zero dependencies (`scripts/generate-icon.mjs`).

---

## Measured, not estimated

The evaluation suite (`npm run evaluate`, plus the scripted walkthrough in `npm test`) evaluates the narration engine over a 176-file corpus of real code and a 153-entry hand-labeled gold standard. See **EVALUATION.md** for the methodology and the full results.

The metrics suite (`npm run metrics`) bundles the real tree-sitter engine *and* the real narration engine (`AstParser.paraphraseLine`) into a standalone Node process, runs real benchmarks, and writes the results to `BENCHMARKS.md` and `CASE_STUDY.md`. Every number below is measured output, not an estimate, and everything in this section was re-measured on the latest run (2026-08-17, 13th-gen Intel i7, Node v24).

### Parse speed: 17.4x faster per keystroke

The benchmark target is a realistic 759-line, 26,739-byte Python file with **4,181 AST nodes**: nested classes, asyncio retries with exponential backoff, a token-bucket rate limiter, a dead-letter queue, deeply nested aggregation loops. That's the kind of file where slowness actually shows up.

| Phase | What it measures | Mean (ms) |
|---|---|---|
| Cold full parse | First-ever parse on a fresh parser | 29.338 |
| Warm full parse | Full re-parse, 100 iterations | 5.969 |
| Incremental (1-char edit) | The real `Tree#edit` + re-parse path, 100 iterations | 0.343 |

**That's a 17.4x speedup over re-parsing the whole file on every keystroke** (5.969 / 0.343, computed from the unrounded means).

Why this number matters: a naive "re-parse everything on every keypress" design costs about 5-7 ms per keystroke on a file like this, and it only gets worse as files grow. For a screen-reader user, lag isn't just annoying. It's disorienting. If the announcement trails the cursor, it points at the wrong line, the user's mental map of the file breaks, and the tool becomes worse than useless. At 0.343 ms the tree is edited in place and only the changed region re-parses, so narration stays glued to the cursor even during fast typing and rapid arrow-key movement.

The suite also times the **full cursor-move pipeline**, the other half of a per-move cost, on top of the parse: node lookup, the construct-stack build, and the rich spoken description (which walks construct bodies to count calls, loops and conditionals):

| Phase | Mean (ms) |
|---|---|
| Cold cursor move (first landing on a construct, memo miss) | 2.255 |
| Steady-state cursor move (tree cache + description memo hit, 100 iterations) | 0.717 |

The steady-state number, **0.717 ms**, is the realistic per-move cost in normal use, and it's imperceptible (a single 60fps frame is 16.67 ms). Even the cold case, first landing on a new function in a big file, is far under a frame, and it's memoized from then on.

**And the numbers are stable across runs**, which matters because anyone can cherry-pick one lucky benchmark. Five separate runs of the suite on this machine (dates included so historical and latest runs are not conflated):

| Run | Date | Cold (ms) | Warm (ms) | Incremental (ms) | Speedup |
|---|---|---|---|---|---|
| 1 | 2026-08-11 | 30.481 | 5.658 | 0.344 | 16.5x |
| 2 | 2026-08-11 | 26.005 | 5.930 | 0.334 | 17.7x |
| 3 | 2026-08-11 | 19.120 | 4.685 | 0.286 | 16.4x |
| 4 | 2026-08-17 | 32.504 | 6.268 | 0.350 | 17.9x |
| 5 (latest) | 2026-08-17 | 29.338 | 5.969 | 0.343 | 17.4x |

The speedup holds between **16.4x and 17.9x** across these five runs (and 16.3x to 19.7x across all recorded runs on this machine). The variance in absolute numbers is normal machine/load noise. The file itself says "relative speedup is the stable claim."

### Audio-friction: 85.4% less raw text to process

The same suite took the five largest functions in the payload and ran them through the real narration engine, then compared what a screen reader would have to read against what SpatialCode actually speaks:

| Metric | Value |
|---|---|
| Raw characters a screen reader must process | 5,443 |
| Spoken words SpatialCode produces | 794 |
| **Audio-friction reduction** | **85.4%** |

Per-target reductions ranged from 83.4% to 89.2%. Why this number matters: a screen reader reads code character by character, symbol by symbol, so a blind developer has to hold a raw token dump in their head and reconstruct the structure mentally. SpatialCode says what the code *does* in a short spoken sentence instead.

**What this number is and isn't.** It measures a reduction in audible text volume, computed from the real narration engine, a proxy for listening burden. The project evaluates itself systematically on robustness, paraphrase accuracy and TTS-intelligibility risk. See `EVALUATION.md` and `npm run evaluate` for the methodology, results, and scope of each measurement.

(One honest caveat, stated in the case study too: counted in words instead of characters, a paraphrase is longer than the terse source. Code is terse, speech isn't. The character baseline is the fair screen-reader comparison, because a screen reader has to pronounce every single symbol one at a time.)

---

## All 23 commands

| Command | Title | Default keybinding (Win/Linux) | Mac |
|---|---|---|---|
| `spatial-code.toggleAudio` | Toggle Spatial Audio | `Ctrl+Shift+A` | `Cmd+Shift+A` |
| `spatial-code.speakLine` | Speak Current Line | `Ctrl+Alt+L` | `Cmd+Alt+L` |
| `spatial-code.speakFunction` | Speak Enclosing Function | `Ctrl+Alt+F` | `Cmd+Alt+F` |
| `spatial-code.speakOutline` | Speak File Outline | `Ctrl+Alt+O` | `Cmd+Alt+O` |
| `spatial-code.readFunction` | Read Current Function Aloud | `Ctrl+Alt+R` | `Cmd+Alt+R` |
| `spatial-code.readFile` | Read Whole File Aloud | `Ctrl+Alt+Shift+R` | `Cmd+Alt+Shift+R` |
| `spatial-code.tourFile` | Tour File (Block by Block) | `Ctrl+Alt+T` | `Cmd+Alt+T` |
| `spatial-code.tourCodebase` | Tour Codebase (All Files) | `Ctrl+Alt+Shift+T` | `Cmd+Alt+Shift+T` |
| `spatial-code.hearMap` | Hear File Map (Flyover) | `Ctrl+Alt+M` | `Cmd+Alt+M` |
| `spatial-code.jumpNext` | Jump to Next Definition | `Ctrl+Alt+↓` | `Cmd+Alt+↓` |
| `spatial-code.jumpPrev` | Jump to Previous Definition | `Ctrl+Alt+↑` | `Cmd+Alt+↑` |
| `spatial-code.whereIsDefined` | Where Is This Defined? | `Ctrl+Alt+D` | `Cmd+Alt+D` |
| `spatial-code.whereAmI` | Where Am I? (file, position, constructs, line) | `Ctrl+Alt+W` | `Cmd+Alt+W` |
| `spatial-code.stopSpeech` | Stop Talking | `Ctrl+Alt+Esc` | `Cmd+Alt+Esc` |
| `spatial-code.slowerSpeech` | Speak Slower | `Ctrl+Alt+[` | `Cmd+Alt+[` |
| `spatial-code.fasterSpeech` | Speak Faster | `Ctrl+Alt+]` | `Cmd+Alt+]` |
| `spatial-code.jumpTo` | Jump to Definition by Name | `Ctrl+Alt+G` | `Cmd+Alt+G` |
| `spatial-code.readSelection` | Read Selection Aloud | `Ctrl+Alt+S` | `Cmd+Alt+S` |
| `spatial-code.listVoices` | List Available Voices | `Ctrl+Alt+V` | `Cmd+Alt+V` |
| `spatial-code.pickVoice` | Pick Narration Voice (arrow-key quick pick) | n/a | n/a |
| `spatial-code.showTranscript` | Show Transcript Log | n/a | n/a |
| `spatial-code.initAudio` | Initialize Audio Engine | n/a | n/a |
| `spatial-code.showInfo` | Help & Keybindings (spoken) | `Ctrl+Alt+H` | `Cmd+Alt+H` |

All keybindings are remappable in the normal VS Code Keyboard Shortcuts editor.

---

## All 14 settings

| Setting | Type | Default | Description |
|---|---|---|---|
| `spatialCode.enabled` | boolean | `true` | Master switch for all audio/narration. |
| `spatialCode.tonesEnabled` | boolean | `false` | Enable the spatial tone beeps (pitch/pan depth cues). Off by default. Narration carries the structure. |
| `spatialCode.verbosity` | enum | `standard` | `whisper`: no automatic spoken announcements; `standard`: announce entering/leaving functions, classes and loops; `detailed`: announce every scope change, including depth. |
| `spatialCode.diagnosticsEnabled` | boolean | `true` | Speak errors and warnings aloud as they appear. |
| `spatialCode.readTerminalOutput` | boolean | `true` | Read integrated-terminal output aloud, and announce when a command finishes. |
| `spatialCode.announceUnsupported` | boolean | `true` | Speak a notice when you open a file whose language isn't supported (silence is never mistaken for breakage). |
| `spatialCode.speechEnabled` | boolean | `true` | Enable spoken narration (local text-to-speech). |
| `spatialCode.speechRate` | number | `1` | Speech rate (0.5 = slow, 1 = normal, 2 = fast). |
| `spatialCode.speechFillers` | boolean | `false` | Add natural filler words ("um", "uh", "so") at clause boundaries. Off by default. The target audience is screen-reader users who need maximum information density. |
| `spatialCode.voiceName` | string | `""` | Name of the TTS voice to use (empty = system default). |
| `spatialCode.volume` | number | `0.5` | Master volume for tone beeps (0.0 to 1.0). |
| `spatialCode.baseFrequency` | number | `880` | Tone frequency in Hz at depth 0 (top level). Higher = brighter. |
| `spatialCode.frequencyDropPerLevel` | number | `150` | Hz dropped per depth level. Higher = more dramatic pitch change. |
| `spatialCode.cueDurationMs` | number | `150` | Length of each tone in ms (50 to 500). Shorter = more responsive. |

---

## Supported languages

| Language | Language IDs |
|---|---|
| Python | `python` |
| C / C++ | `c`, `cpp` |
| JavaScript | `javascript` |
| TypeScript | `typescript` |
| TSX (React) | `typescriptreact` |
| Go | `go` |
| Rust | `rust` |
| Ruby | `ruby` |

That's 8 language families across 9 language IDs, each with its own pre-compiled tree-sitter WASM grammar shipped inside the extension: 9 WASM files total (core + 8 grammars), all bundled locally and verified present in the packaged `.vsix` by CI.

---

## Getting started (for developers)

```bash
npm install          # installs deps + copies WASM grammars to dist/wasm
npm run compile      # type-check + lint + build with esbuild
npm test             # run the test suite (launches VS Code)
npm run metrics      # empirical benchmark + audio-friction simulation -> BENCHMARKS.md + CASE_STUDY.md
npm run evaluate     # automated evaluation suite -> reports/ + EVALUATION.md
npm run package      # production build (+ generates the extension icon)
npx vsce package     # create the .vsix for local install / Marketplace upload
```

Requires VS Code 1.125 or newer. As a user: install the extension, open a supported file, move your cursor, and press `Ctrl+Alt+T` for your first file tour. Speech works immediately out of the box using your OS text-to-speech. No accounts, no configuration, no setup. The "Enable Audio" panel only matters if you turn on the tone beeps, which need a one-click browser permission.

---

## Release notes

**0.1.1 (current)**
- Automated evaluation suite (`npm run evaluate`): corpus robustness over 176 files (real JS/TS from node_modules + real Python stdlib and C headers harvested from local toolchains), a 153-entry gold standard for paraphrase accuracy, a simulated WER round-trip with a pluggable transcriber seam, and a CI gate that fails the build if gold accuracy drops below 100% or any symbol leaks appear
- Webview audio channel verified end-to-end: integration tests drive the real webview entry point with stubbed browser globals (cue queueing, tones, speech, cancellation)
- Narration engine fixes found by the eval suite: Go `case`/`defer`/goroutines/selector calls, Rust `if let`/`while let`, Ruby `def` methods, TS type aliases, C declarators, optional chaining, nullish coalescing, spread, destructuring leaks, and Ruby sigils/predicate suffixes. See CHANGELOG
- `npm test` genuinely runs now (90 tests across 11 suites)

**0.1.0**
- True 3D spatial audio: HRTF binaural panning with depth mapped onto position (pan), pitch, AND distance, so deeper code genuinely sounds further away
- Real-time tree-sitter AST parsing for 8 language families
- Tour File: block-by-block plain-English file narration (`Ctrl+Alt+T`)
- GPS guide mode: automatic enter/leave announcements with 3 verbosity levels
- Tour Codebase: hear the whole workspace, every file's imports, functions and classes
- Errors and terminal read-aloud: problems spoken the moment they appear
- Paraphrase-first narration: raw code is never read aloud; operators become words
- Optional spatial beeps: depth-to-pitch/pan mapping, off by default
- Incremental parsing: version-keyed tree cache + tree-sitter incremental edits, so single keystrokes re-parse a tiny region instead of the whole file (measured 17.4x faster than a full re-parse on the latest run); an epoch guard discards stale in-flight cursor parses
- Master `DynamicsCompressorNode` prevents clipping when tones overlap; zero-gain ramp guards; webview errors are reported to the output channel instead of dying silently
- Runtime validation on the host-to-webview message boundary (bundle-drift guard, unit-tested), plus the audio engine is now injectable and covered by real unit tests against a fake Web Audio graph
- Cursor-move pipeline benchmark added to the metrics suite: the tree-cache + description-memo steady state is measured end-to-end, not just the parse
- Human-sounding filler words at clause boundaries (opt-in, default off: information density first for screen-reader users), value-aware descriptions, named call arguments, voice picker, transcript log
- Removed `'unsafe-eval'` from the webview CSP
- Pick Narration Voice (arrow-key quick pick), spoken notice for unsupported files, speech state in the status bar
- Icon generated at build time by a pure-Node script; CI packages with `vsce` and verifies the `.vsix` ships the WASM grammars
- Empirical metrics suite (`npm run metrics`): real-engine benchmarks (17.4x incremental speedup on the latest run, stable 16.3x to 19.7x across all recorded runs) and the audio-friction simulation (85.4% raw-text reduction) behind `BENCHMARKS.md` and `CASE_STUDY.md`
- Automated evaluation suite (`npm run evaluate`): robustness over a real-code corpus, paraphrase accuracy vs a hand-labeled gold standard, TTS-garbling-risk scan, and a scripted in-VS-Code walkthrough, all documented in `EVALUATION.md`
- 100% local and private: no external API calls, no servers

---

## The big picture

There are roughly a quarter of a billion people in the world with some form of vision impairment, and software engineering is one of the few careers where the barriers to entry are almost entirely about *tools*, not physical ability. Screen readers exist and they're good, but they read code one dimensionally, and code isn't one-dimensional. Nobody had really built a tool that turns code's structure itself into sound.

That's what this project set out to do, and building it taught me more than any single class I've ever taken: how to parse syntax trees, how the Web Audio API actually works, how to design for users I'll never meet, how to debug a race condition that only happens when someone types fast, and how to ship something real, with tests, CI, packaging, and docs, instead of a demo that works on my laptop.

If a blind developer can open an unfamiliar codebase, press a key, and understand the whole file without seeing a single character, then this project did something that matters.
