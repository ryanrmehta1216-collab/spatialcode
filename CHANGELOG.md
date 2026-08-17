# Change Log

All notable changes to the "spatial-code" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [0.1.1] - evaluation suite & engine hardening

### Added
- Automated evaluation suite (`npm run evaluate`, EVALUATION.md): a corpus
  robustness harness over 175+ files, a 153-entry hand-labeled gold standard
  for paraphrase accuracy, a simulated TTS word-error-rate round-trip, and a
  scripted task walkthrough that drives the real extension in real VS Code
  (`reports/`).
- Real-code evaluation corpus for Python (CPython stdlib) and C (mingw-w64
  headers), harvested from local toolchains with provenance notes
  (`scripts/harvest-corpus.mjs`, `test-fixtures/eval-corpus/real-*`).
- Webview end-to-end integration tests: the real webview entry point driven
  with stubbed browser globals — cue queueing while audio is blocked,
  speech/tones, read-script sequencing, and cancellation.

### Fixed
- Go `case`/`default` clauses, Rust `if let`/`while let`, Ruby `def` methods,
  and TypeScript type aliases were never announced as constructs (missing
  grammar node types) — now narrated.
- Symbol leaks into spoken narration: backslashes from regex literals,
  brackets from computed names and destructuring, Ruby sigils (`@argv`) and
  predicate suffixes (`valid?`, `block_given?`), and `|` dropped from type
  unions (now "string or number").
- Go/Rust method calls narrated as "Calls f" (the target was lost) — now
  "Calls Close on f". Go `defer`/goroutines speak as "Defers …" / "Starts …".
- Optional chaining read as "user if name" — now "user name"; `??` reads "or".
- Jump-to-definition never advanced when standing on a definition; "next" is
  now strictly after the cursor.
- `npm test` was broken (one suite used BDD `describe`/`it` under a TDD
  runner) — the full suite now genuinely runs (90 tests).
- Removed dead `playSilentCue` code.

## [0.1.0]

### Added
- Incremental parsing: documents keep a version-keyed tree cache and single keystrokes re-parse via tree-sitter incremental edits (no more full-file re-parse on every edit); an epoch guard discards stale in-flight cursor parses.
- Master DynamicsCompressorNode in the webview DSP engine (overlapping tones no longer clip), zero-gain exponential-ramp guards, and webview error reporting (message handler / window error / unhandled rejection → output channel).
- Removed `'unsafe-eval'` from the webview CSP.
- Voice support: `pickVoice` arrow-key quick pick, `spatialCode.voiceName` setting, `listVoices` command (Ctrl+Alt+V) that speaks every installed TTS voice, and a one-time warning when the system has no text-to-speech at all.
- `showTranscript` command that opens the SpatialCode output log where every spoken announcement is written.
- One-time spoken notice for unsupported file types (`spatialCode.announceUnsupported`), spoken file announcements when switching editors (name, imports, structure summary), and spoken confirmations for toggling/initializing audio plus a one-time startup welcome.
- Status bar shows speech rate / voice / mute state.
- Orientation & control commands: `whereAmI` (file, position, constructs, line), `stopSpeech`, `slowerSpeech`/`fasterSpeech` (spoken rate control), `jumpTo` (jump to a definition by name), `readSelection` (paraphrased read-back), and a spoken `showInfo` help cheat-sheet.
- Everywhere narration: clicking anywhere in a file speaks the statement under the cursor ("Line 12. Declares data, set to the result of calling fetch"), not just construct boundaries.
- Human-sounding speech: natural filler words ("um", "uh", "so", "you know") at clause boundaries; toggleable via `spatialCode.speechFillers`.
- Value-aware variable declarations ("Declares data, set to the result of calling fetch") and named call arguments ("Calls fetch with 2 arguments: url, options").
- Read File / Tour File intros now announce the file's imports up front.
- Unit tests for the AST narration engine (describeAtCursor / paraphraseLine / getOutline / extractImports), the filler-word module, the DSP audio engine (fake Web Audio graph), the message-handler boundary, message-protocol runtime guards, text cleaning, voice matching, and the pure host-side utilities; GitHub Actions CI runs type-check, lint and tests on Linux/Windows/macOS.
- `scripts/generate-icon.mjs` generates the extension icon at build time (pure Node, no deps); `media/icon.png` referenced in package.json so `vsce package` succeeds.
- CI now packages with `vsce` and verifies the `.vsix` ships the WASM grammars.

### Fixed
- Incremental-parse race: a document edit landing mid-parse invalidates the cached tree instead of corrupting it; non-ASCII text falls back to full parses (byte-column safety).
- Toolchain alignment: `@types/node` pinned to the Node 20 series (matching CI and the VS Code extension-host runtime) instead of 24.x; test-only types (mocha) moved to `tsconfig.test.json` so production source can't see test globals.
- WASM copy failures are now fatal: `copy-wasm.mjs` exits non-zero on missing/failed grammars and `esbuild.js` stops the build instead of warning — a broken distribution can no longer ship silently.
- CI no longer regenerates `BENCHMARKS.md`/`CASE_STUDY.md` (they are machine-specific local proof artifacts); added a 30-minute job timeout and a `.vscode-test` download cache.
- Host-side pure orchestration logic (debounce, incremental-edit descriptors, GPS narration diffing, extension→language map) extracted from `extension.ts` into `src/host-utils.ts` with a dedicated test suite.
- Dependency `overrides` pin transitive CVE patches (`diff`, `serialize-javascript`); documented in the README security section.
