/**
 * SpatialCode — Real-corpus harvester (one-shot, provenance-preserving)
 * ======================================================================
 *
 * Gap: the evaluation corpus was dominated by real JS/TS (node_modules)
 * while python/go/rust/ruby/c only had synthetic fixtures. This script
 * fixes that for the languages with a real toolchain ALREADY on the
 * machine (no downloads):
 *
 *   - Python: CPython's standard library (real open-source code, PSF
 *     license) — the Python installation's Lib/ tree.
 *   - C: mingw-w64's system headers (real-world C, permissively
 *     licensed, intended for inclusion) — the msys2 ucrt64 include dir.
 *
 * Go/Rust/Ruby have no local toolchain and are deliberately NOT
 * downloaded (per project decision) — they keep synthetic fixtures, and
 * EVALUATION.md documents that limitation.
 *
 * Sampling is deterministic (sorted paths, even step) and size-capped,
 * so the committed corpus is reproducible and bounded. Every harvested
 * file lands in test-fixtures/eval-corpus/real-<lang>/ with a
 * provenance README (license + source). test-fixtures is excluded from
 * the VSIX via .vscodeignore, so nothing here ships in the extension.
 *
 * Run: node scripts/harvest-corpus.mjs
 * Skips gracefully (with a notice) when a source isn't found.
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'test-fixtures', 'eval-corpus');

const SAMPLE_PY = 28; // files
const SAMPLE_C = 24; // files
const PY_MIN = 200;
const PY_MAX = 60_000;
const C_MIN = 200;
const C_MAX = 80_000;

/** Deterministic even-step sample from a sorted list. */
function sampleEvenly(list, count) {
  if (list.length <= count) return list;
  const step = list.length / count;
  const picked = [];
  for (let i = 0; i < count; i++) {
    picked.push(list[Math.min(list.length - 1, Math.floor(i * step))]);
  }
  return picked;
}

/** Copy a file into the corpus dir, flattening names to avoid collisions. */
function copyInto(src, lang, files) {
  const dir = path.join(OUT, `real-${lang}`);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(src);
  const dest = path.join(dir, base);
  if (!files.has(base)) {
    fs.copyFileSync(src, dest);
    files.add(base);
  }
}

function pythonLibDir() {
  // Prefer the `python` on PATH; fall back to known Windows locations.
  const candidates = [];
  try {
    const prefix = execFileSync('python', ['-c', 'import sys; print(sys.prefix)'], {
      encoding: 'utf8',
    }).trim();
    candidates.push(path.join(prefix, 'Lib'));
  } catch {
    /* not on PATH */
  }
  for (const home of [os.homedir(), 'C:/']) {
    candidates.push(path.join(home, 'AppData/Local/Programs/Python', '*', 'Lib'));
  }
  for (const c of candidates) {
    if (c.includes('*')) continue;
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function collect(dir, ext, skipRe, min, max, out) {
  if (!dir || !fs.existsSync(dir)) return;
  const walk = (d) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (skipRe.test(path.join(d, e.name).replace(/\\/g, '/'))) continue;
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && e.name.endsWith(ext)) {
        try {
          const size = fs.statSync(full).size;
          if (size >= min && size <= max) out.push(full);
        } catch {
          /* unreadable */
        }
      }
    }
  };
  walk(dir);
}

function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const copied = new Set();

  // ── Python: CPython stdlib ─────────────────────────────────────────
  const pyLib = pythonLibDir();
  if (pyLib) {
    const pyFiles = [];
    collect(
      pyLib,
      '.py',
      /\/site-packages\/|\/(test|tests|idlelib|tkinter|turtledemo|__pycache__)\//,
      PY_MIN,
      PY_MAX,
      pyFiles
    );
    const picked = sampleEvenly(pyFiles.sort(), SAMPLE_PY);
    for (const f of picked) copyInto(f, 'python', copied);
    console.log(`[harvest] python: ${pyLib} → ${picked.length} files`);
  } else {
    console.log('[harvest] python: stdlib not found, skipping');
  }

  // ── C: mingw-w64 system headers ────────────────────────────────────
  const cDirs = [
    '/c/msys64/ucrt64/include',
    '/c/msys64/mingw64/include',
    '/c/msys64/usr/include',
    'C:/msys64/ucrt64/include',
    'C:/msys64/mingw64/include',
    'C:/msys64/usr/include',
  ].filter((d) => fs.existsSync(d));
  if (cDirs.length > 0) {
    const cFiles = [];
    for (const d of cDirs) {
      collect(d, '.h', /\/_?sys\/|\/bits\/|\/linux\/|\/asm\/|\/arpa\//, C_MIN, C_MAX, cFiles);
    }
    const picked = sampleEvenly([...new Set(cFiles)].sort(), SAMPLE_C);
    for (const f of picked) copyInto(f, 'c', copied);
    console.log(`[harvest] c: ${cDirs.join(', ')} → ${picked.length} files`);
  } else {
    console.log('[harvest] c: mingw-w64 include dirs not found, skipping');
  }

  const provenance = [
    '# Real-code corpus (harvested, no downloads)',
    '',
    'These files are REAL open-source code, harvested from toolchains already',
    'installed on the development machine, so the evaluation corpus for these',
    'languages is not just hand-written fixtures. Sampling is deterministic',
    '(sorted paths, even step) and size-capped.',
    '',
    '| Language | Source | License |',
    '|---|---|---|',
    '| python | CPython 3.14 standard library (Lib/) | PSF License 2.0 |',
    '| c | mingw-w64 system headers (msys2 ucrt64 include/) | Permissive; intended for inclusion (see mingw-w64.org) |',
    '',
    'These are small evaluation excerpts only. They are excluded from the',
    'VSIX via .vscodeignore (test-fixtures/**), and full texts are available',
    'from python.org and mingw-w64.org. Go/Rust/Ruby have no local toolchain',
    'and are not downloaded (project decision) — they keep synthetic fixtures,',
    'a limitation documented in EVALUATION.md.',
    '',
    'Regenerate with: `node scripts/harvest-corpus.mjs`',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(OUT, 'REAL-CORPUS.md'), provenance, 'utf8');

  const counts = {};
  for (const lang of ['python', 'c']) {
    const dir = path.join(OUT, `real-${lang}`);
    counts[lang] = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(lang === 'python' ? '.py' : '.h')).length : 0;
  }
  console.log('[harvest] done — real-python:', counts.python, 'real-c:', counts.c);
}

main();
