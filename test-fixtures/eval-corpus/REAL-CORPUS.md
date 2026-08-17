# Real-code corpus (harvested, no downloads)

These files are REAL open-source code, harvested from toolchains already
installed on the development machine, so the evaluation corpus for these
languages is not just hand-written fixtures. Sampling is deterministic
(sorted paths, even step) and size-capped.

| Language | Source | License |
|---|---|---|
| python | CPython 3.14 standard library (Lib/) | PSF License 2.0 |
| c | mingw-w64 system headers (msys2 ucrt64 include/) | Permissive; intended for inclusion (see mingw-w64.org) |

These are small evaluation excerpts only. They are excluded from the
VSIX via .vscodeignore (test-fixtures/**), and full texts are available
from python.org and mingw-w64.org. Go/Rust/Ruby have no local toolchain
and are not downloaded (project decision) — they keep synthetic fixtures,
a limitation documented in EVALUATION.md.

Regenerate with: `node scripts/harvest-corpus.mjs`
