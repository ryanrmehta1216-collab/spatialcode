# CASE STUDY — audio-friction reduction, computed

> Generated automatically by `npm run metrics` (scripts/generate-metrics.ts).
> The spoken-word counts below come from the REAL SpatialCode narration engine
> (`AstParser.paraphraseLine` in src/ast-parser.ts) running the exact lines of the
> benchmark payload. The baseline is a standard screen reader that must process
> every raw character of the same code.

## The question

Screen readers read code one line at a time, character by character, symbols and
all. A developer navigating with audio has to hold that raw token stream in their
head and reconstruct the structure mentally. SpatialCode instead **paraphrases**
each line from the AST into a short spoken sentence — it says what the code
*does*, not what it says.

How much less audio does the listener have to process for the same information?

## The math

For each target function:

```text
baseline  = raw characters in the function source (what a screen reader reads)
spatial   = spoken words produced by the real paraphrase engine
           (the "Line N: ..." prefix is stripped; blanks are not counted)

char-reduction %  = (baseline - spatial) / baseline * 100
word-reduction %  = (raw words in source - spatial) / (raw words in source) * 100
```

Both deltas are reported. The char delta is the headline (symbol-heavy code is
the worst case for a screen reader, which reads character by character); the word
delta is the same comparison in matched units — it is expected to be negative
because a paraphrase speaks in sentences while code is written in tokens.

## Targets measured

The five largest top-level functions/classes in `scripts/simulation-payload.py`,
measured through the production pipeline:

| Target | Kind | Lines | Line count | Raw chars | Raw words | Symbols | Spoken words | Char reduction | Word reduction |
|---|---|---|---|---|---|---|---|---|---|
| `cross_region_rollup` | function | 453–485 | 33 | 1,316 | 119 | 145 | 218 | 83.4% | -83.2% |
| `_send_with_retry` | function | 583–613 | 31 | 1,412 | 90 | 114 | 226 | 84.0% | -151.1% |
| `generate_events` | function | 657–686 | 30 | 886 | 81 | 104 | 134 | 84.9% | -65.4% |
| `__init__` | function | 525–550 | 26 | 1,052 | 80 | 90 | 114 | 89.2% | -42.5% |
| `run_processor` | function | 687–712 | 26 | 777 | 79 | 73 | 102 | 86.9% | -29.1% |

## Aggregate

| Metric | Total |
|---|---|
| Raw characters (screen-reader baseline) | 5,443 |
| Raw words in source | 449 |
| Symbols (non-word chars) | 526 |
| Spoken words (SpatialCode) | 794 |
| **Audio-friction reduction (char baseline)** | **85.4%** |
| **Audio-friction reduction (word baseline)** | **-76.8%** |

## Interpretation

Across the 5 measured targets, the listener is asked to process
**85.4% fewer audible units** than a screen reader.
Counted in words instead, the paraphrase is 76.8% longer
than the raw source — the honest cost of speaking in sentences: code is terse,
speech is not. That is why the char baseline is the fair screen-reader comparison:
a screen reader must pronounce every character and symbol name one at a time.

That reduction is the whole point of the project: for the same information, a
blind developer hears a short, structured explanation instead of a raw token
dump. Less audio to hold in memory means more working memory left for actually
reasoning about the code. This is a plausible mechanism, but it is an
inference from the volume reduction — not a measurement of cognitive load
itself.

## Honest limitations

- This is a **simulation**, not human telemetry. It measures the reduction in
  audible units a screen-reader baseline must process; it does NOT claim a
  measured reduction in real developers' cognitive load — that would require
  human testing. Use this number as an audio-volume proxy, not a brain metric.
- The baseline counts raw characters, which is conservative: real screen readers
  often speak symbols by name ("open paren", "colon"), making the raw dump even
  longer than the character count suggests.
- Paraphrases are generated per line; a human listener still benefits from the
  enter/leave construct announcements and file tours that the per-line counts
  do not include here.

## Re-running

```bash
npm run metrics
```
