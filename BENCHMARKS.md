# BENCHMARKS — tree-sitter parse performance (empirical)

> Generated automatically by `npm run metrics` (scripts/generate-metrics.ts).
> All timings are wall-clock milliseconds via `performance.now()` on the machine
> listed below. Nothing here is estimated — every number was measured.

## Environment

| Environment | Value |
|---|---|
| Node.js | v24.18.0 |
| Platform | win32 10.0.26200 (x64) |
| CPU | 13th Gen Intel(R) Core(TM) i7-13620H |
| Logical cores | 16 |
| Measured on | 2026-08-17T04:33:51.697Z |

## Benchmark target

Payload: `scripts/simulation-payload.py` — a realistic 500+ line Python
realtime-ingestion pipeline (nested classes, asyncio retries with exponential
backoff, token-bucket rate limiting, dead-letter queue, deeply nested
aggregation loops).

| Metric | Value |
|---|---|
| File size | 26,739 bytes |
| Lines | 759 |
| AST nodes (named, full parse) | 4,181 |
| Grammar | tree-sitter-python.wasm (web-tree-sitter 0.26.x, ABI 15) |

## Methodology

1. **Cold parse** — the first-ever parse of the payload on a fresh parser. The
   WASM core and grammar module are loaded before timing starts, so this is a
   pure first-parse number. Measured once.
2. **Warm full parse** — the same text re-parsed 100 times on fresh parsers;
   the mean is reported. This is what a naive "re-parse the whole file on every
   keystroke" implementation would cost per keystroke.
3. **Incremental parse** — 100 simulated single-character keystrokes. Each
   iteration fully parses the original text (untimed), applies a one-space insert
   edit descriptor to that tree (`Tree#edit`), then times ONLY the incremental
   re-parse of the changed text — the exact path the extension takes on a single
   ASCII edit.
4. **Speedup** — the reported speedup is computed from the unrounded mean
   timings before they are rounded for display, so recomputing it from the
   printed rounded values may differ by a rounding step.
5. **Full cursor-move pipeline** — 100 describeAtCursor calls at a deep cursor
   position inside the largest function, with the tree cache warm. This
   measures the OTHER half of a per-move cost: node lookup, construct-stack
   build, and the rich spoken description (which walks construct bodies to
   count calls, loops and conditionals). Two numbers are reported:
   "cold" (first landing on a new construct — description memo miss) and
   "steady-state" (repeated moves — memo hit).

## Results

| Phase | Iterations | Mean (ms) | Min (ms) | Max (ms) |
|---|---|---|---|---|
| Cold full parse | 1 | 29.338 | 29.338 | 29.338 |
| Warm full parse | 100 | 5.969 | 5.084 | 9.342 |
| Incremental (1-char edit) | 100 | 0.343 | 0.256 | 1.370 |

**Incremental speedup vs full re-parse: 17.4x**

### Full cursor-move pipeline (parse reuse + description build)

| Phase | Iterations | Mean (ms) |
|---|---|---|
| Cold cursor move (new construct, memo miss) | 1 | 2.255 |
| Steady-state cursor move (tree + memo hit) | 100 | 0.717 |

The steady-state number is the realistic per-move cost in normal use:
the tree is already cached (0 parses) and the description memo means
familiar constructs cost a lookup, not a re-walk. The cold number is
what you pay when the cursor first enters a new function/class on a
large file — still well under one frame, and memoized from then on.

### Reading the numbers

- A naive per-keystroke full re-parse costs a mean of 5.969 ms on this
  machine. The incremental path costs a mean of 0.343 ms —
  17.4x faster per keystroke.
- That difference is exactly why rapid cursor movement and fast typing stay
  responsive on large files: the tree is edited in place and only the changed
  region is re-parsed.
- Numbers are machine- and load-dependent; relative speedup is the stable claim.

## Re-running

```bash
npm run metrics
```

Regenerates this file and `CASE_STUDY.md` from a fresh measurement pass.
