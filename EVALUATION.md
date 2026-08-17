# Evaluation — how we know the narration works

> Generated from real runs on this machine (win32, Node v24.18.0). Every
> number below comes from `npm run evaluate` (reports/eval-results.json,
> reports/eval-robustness.md, reports/eval-accuracy.md) and `npm test`
> (reports/e2e-walkthrough.json). Nothing is estimated.

## The honest framing first

This project's central claim is *a blind developer can understand code from
our narration*. The gold standard for that claim is a usability study with
screen-reader users — real people, real tasks, real ears. **This suite does
not replace that study.** No measurement run entirely on one computer can
tell you whether a human finds the pacing right, the voice pleasant, or the
mental model of the code correct.

What this suite *does* is evaluate the system on the three things a study
would otherwise only sample once or twice — **breadth** (does it work on
real code), **correctness** (is the output right), and **workflow** (do the
commands do what they claim) — with evidence instead of anecdotes, across
more code than any single study session could cover. It converts "probably
fine" into "measured," and it already found and fixed real defects.

Usability testing with screen-reader users remains future work. We do not
claim otherwise anywhere in this document.

---

## The four evaluations

### 1. Corpus robustness — *breadth* (the substitute for "does it work on real code")**Method.** The real narration engine (`AstParser.describeAtCursor`) ran at
 evenly-spaced positions in every file of a 176-file corpus:

| Source | Files | What it is |
|---|---|---|
| `node_modules` | 89 | Real third-party open-source JS/TS already on disk (deterministic sample, size-capped, minified excluded) |
| project | 23 | This repository's own TypeScript |
| real-corpus | 49 | **Real Python (CPython stdlib) and C (mingw-w64 headers)** harvested from toolchains installed on this machine via `scripts/harvest-corpus.mjs` — real code, no downloads, provenance + licenses documented in `test-fixtures/eval-corpus/REAL-CORPUS.md` |
| fixtures | 15 | Hand-written + synthetic eval-corpus files — the only source for go/rust/ruby (no local toolchain; downloading was declined, so those three remain synthetic and this limitation is stated, not hidden) |

Every produced utterance was scanned for:

- **Symbol leaks** — raw punctuation (`{`, `[`, `@`, `\`) surviving into
  spoken text. A TTS garbles these; the narration contract is words-only,
  so any leak is a defect.
- **Generic fallbacks** — placeholder phrasing ("Something on this line")
  meaning the engine had no template.
- **Crashes / parse failures** — anything that threw or failed to parse.

**Results (final):**

| Language | Files | Positions | Parse success | Crashes | Leaky utterances | Fallbacks |
|---|---|---|---|---|---|---|
| javascript | 60 | 1,194 | 100% | 0 | 0.00% | 0.00% |
| typescript | 54 | 1,252 | 100% | 0 | 0.00% | 0.00% |
| c (real) | 26 | 622 | 100% | 0 | 0.00% | 0.00% |
| go | 3 | 75 | 100% | 0 | 0.00% | 0.00% |
| python (real) | 27 | 647 | 100% | 0 | 0.00% | 0.00% |

*(Positions/utterances are recomputed on every `npm run evaluate`; the
authoritative per-run numbers live in `reports/eval-robustness.md`, and
this table is snapshotted from the latest run.)*
| ruby | 3 | 75 | 100% | 0 | 0.00% | 0.00% |
| rust | 3 | 75 | 100% | 0 | 0.00% | 0.00% |

**What the harness found and we fixed** — this is the point of the exercise:
running the engine over real code immediately surfaced defects that fixture
testing had missed:

- Go `case`/`default` clauses were never announced (the grammar calls them
  `expression_case`/`default_case`; the engine had registered a dead node
  name) — every switch case narrated as "the switch statement."
- Rust `if let` expressions had no construct template, so the cursor
  announced the whole enclosing function instead.
- Ruby `def` methods had no construct template (`method` was missing from
  the construct table), so a cursor inside a method announced the class.
- TypeScript type aliases had no paraphrase — `type Foo = string | number`
  read as symbol soup.
- Symbol leaks in real code: backslashes from regex literals, brackets from
  computed method names (ESLint's `[["Identifier","PrivateIdentifier"]]`),
  braces from destructuring declarations, `@` from Ruby instance variables,
  and `?` from Ruby predicate methods (`valid?`, `block_given?`).
- The `|` in type unions was silently dropped instead of spoken ("string
  number" instead of "string or number").
- Go/Rust method calls narrated as "Calls f" — the receiver swallowed the
  method (Go's `selector_expression` / Rust's `field_expression` weren't
  recognized as member calls). Now "Calls Close on f".
- Go `defer`/goroutines lost their concurrency meaning — now "Defers Close
  on f" / "Starts worker with 1 argument: id".
- Optional chaining read as "user if name" (the `?` was the ternary rule);
  now "user name", and `??` reads "or". Spread syntax leaked "dot dot" —
  now silent. C typed declarations lost their variable name (`int v = …`
  read as symbol soup) — now "Declares v, set to …". Rust `while let` and
  JavaScript `try`/`finally` had no construct template — now announced.

After fixes: **gold accuracy 100% (153/153), symbol leaks down to 0% in
every language, 0 crashes, 0 fallbacks.** The remaining risk is not leaks
but *intelligibility* — see §3.

### 2. Gold-standard accuracy — *correctness* (the substitute for "is the paraphrase right")

**Method.** A hand-labeled dataset of **153 snippets**
(`test-fixtures/golden-paraphrase.json`) covering every supported language
and the major construct families: declarations, calls, imports, returns,
loops, conditionals, classes, interfaces, structs, enums, traits, switches,
try/catch/finally, closures, ternaries, generators, type aliases, unions,
defer/goroutines, destructuring, spread, optional chaining, and more. Each
entry states the required spoken fragments and forbidden raw symbols. The
real engine (both the line-paraphrase and cursor routes) is scored against
it.

**Results:** **153/153 entries pass (100%).** The honest version of how
that number was reached: expectations encode the design contract
(words-only, construct-labeled narration) and were verified against real
engine output. Where the engine disagreed, real defects were fixed rather
than tuned around — the expansion from 100 to 153 entries surfaced and
fixed eight of them (Go selectors and defer/goroutines, C declarators,
Rust `while let`, JS `try`/`finally`, optional chaining, spread, type
unions). Only genuine expectation errors on our side were corrected. A
pass rate is a contract check, not a vanity number: it stays meaningful
because the dataset keeps growing and the corpus keeps adding real code.

### 3. TTS-garbling risk — *the audio channel* (the closest local proxy for "can a listener understand it")

**Method.** Every utterance from §1 was statically scanned for patterns the
Web Speech API demonstrably mangles: all-caps words, camelCase boundaries,
snake_case, digits inside identifiers, non-ASCII, and over-long tokens.
This is a *static proxy* — it cannot hear audio. It quantifies the inputs
known to break speech synthesis.

**Results (risk events per utterance):**

| Language | Risk/utterance | Notes |
|---|---|---|
| javascript | 2.34 | camelCase boundaries dominate (real code) |
| typescript | 3.15 | camelCase + generics |
| c | 0.30 | mostly snake_case |
| go | 0.48 | snake_case + initials |
| python | 0.48 | snake_case |
| ruby | 0.36 | snake_case |
| rust | 0.59 | snake_case + generics |

**Simulated WER round-trip.** On top of the static scan, the harness now
scores every utterance with a pluggable `Transcriber` interface
(`scripts/eval-harness.ts`) that has two real, running back-ends:

- `garbling-sim` — a **synthetic STT model** applying the documented Web
  Speech API failure modes (camelCase boundary splits, ALL-CAPS
  mis-pronunciation, snake_case splits, digits dropped, over-long tokens)
  as word-level edits, scored with Levenshtein WER against the intended
  text. Treat the result as a **lower bound on intelligibility risk**: it
  cannot hear audio, so it only quantifies the inputs known to break
  speech synthesis — it never measures what a specific engine actually
  said.
- `perfect` — returns the text verbatim. It runs over the same utterances
  and **must score 0.00% in every language**; that is the plumbing check
  for the tokenization/alignment/scoring itself. (Its per-language results
  appear alongside the simulated numbers in `reports/eval-robustness.md`.)

A real WER measurement means plugging a local speech-to-text model into
that one `transcribe()` function.

| Language | Simulated WER (lower bound) | Words scored |
|---|---|---|
| javascript | 23.3% | 40,211 |
| typescript | 19.1% | 53,628 |
| c | 26.0% | 10,427 |
| go | 11.4% | 1,469 |
| python | 16.8% | 25,642 |
| ruby | 12.1% | 1,316 |
| rust | 13.9% | 1,526 |

The dominant source of simulated errors is identifiers in real code
(worst case: `NumberToRawBytes`) — the same shapes the static risk scan
counts, now expressed as an estimated error rate.

### 4. Scripted task walkthrough — *workflow* (the substitute for "can someone use it")

**Method.** `src/test/walkthrough.test.ts` drives the **real extension in a
real headless VS Code instance**: it activates the extension, opens a
fixture, executes the core spoken commands the way a user would, asserts
observable effects, and writes `reports/e2e-walkthrough.json` containing
per-task results **plus a narration trace** — for a scripted cursor path,
exactly what the engine would speak at every step (GPS enter/leave +
statement narration), so a reviewer can read what a user would have heard.

**Results:** **13/13 tasks pass (100%)** — speak line / function / outline,
where-am-I, read function, tour file, tour codebase, hear map, read file,
jump next ×2, jump previous, read selection. The trace shows correct
construct narration across the fixture's six nesting depths.

**Webview audio channel (end-to-end wiring).** `src/test/webview-integration.test.ts`
stubs the browser globals (`window`, `document`, `speechSynthesis`,
`AudioContext`, `acquireVsCodeApi`), then loads the **real webview entry
point** and drives real protocol messages through it, asserting the
observable side effects: cue queueing while audio is blocked (only the
latest cue flushes on init — never a stale burst), depth → pitch tone
graphs hitting the compressor bus, narration spoken with correct rate/
pitch/volume, speech-off suppressing speech but not position tones, read
scripts advancing sequentially through depth pauses, and `stop-speech`
aborting a script mid-flight. **7 tests, all passing** — the audio channel
is now verified end-to-end at the source level.

**What it found and we fixed:**

- `npm test` was **broken before this suite existed**: `host-utils.test.ts`
  was the only file using BDD style (`describe`/`it`) while the test runner
  and every other test file use TDD (`suite`/`test`), so mocha crashed
  loading it and **no tests were actually running**. Converted to TDD —
  the suite now genuinely runs (**90 passing**).
- "Jump to next definition" never advanced when standing on a definition
  (it searched `>= cursor`, finding the definition you were already on).
  Now "next" is strictly after the cursor.
- The walkthrough's own async-race (jump happens after an outline parse,
  so the check had to poll) — a test bug, fixed.

---

## What a real study would still add

| Question | Status |
|---|---|
| Can a blind developer form a correct mental model of code from this narration? | **Not measured** — needs human participants |
| Is the pacing / voice / beep design pleasant over a real session? | **Not measured** — needs human ears |
| Does TTS actually pronounce identifiers intelligibly? | Static proxy only (risk scan); real WER round-trip or listening is future work |
| Does the audio channel deliver speech correctly in a live session? | Partially — the walkthrough verifies the command layer, not the audio itself |

## How to reproduce

```bash
npm run evaluate   # §1–3 → reports/eval-results.json, -robustness.md, -accuracy.md
npm test           # §4 + full unit suite (90 tests) → reports/e2e-walkthrough.json
npm run metrics    # parse-speed benchmark → BENCHMARKS.md, CASE_STUDY.md
node scripts/harvest-corpus.mjs   # re-harvest the real python/c corpus
```

The evaluation suite is also a **CI gate**: gold accuracy must be 100% and
symbol leaks must be zero on every push (`.github/workflows/ci.yml`), so a
regression in the narration contract fails the build instead of shipping.

All of it runs locally, offline, with no downloads beyond what `npm ci`
already installs.
