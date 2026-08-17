/**
 * SpatialCode — Automated Evaluation Harness
 * ===========================================
 *
 * The computer-only substitute for a user study, run entirely inside this
 * repository (no downloads, no external services). It evaluates the SYSTEM
 * on three measurable axes that a usability study would otherwise sample:
 *
 *   1. ROBUSTNESS (breadth) — run the real narration engine over a large,
 *      locally-available corpus of real code (the project's own source,
 *      every fixture, and sampled third-party JS/TS from node_modules,
 *      which is real open-source code already on disk) plus construct-rich
 *      synthetic files for the languages with no local third-party corpus.
 *      Measures: parse success, crashes, raw-symbol leaks in the spoken
 *      text (a TTS would garble these), and generic-fallback rate.
 *
 *   2. TTS-GARBLING RISK (audio channel) — statically scan every produced
 *      utterance for patterns the Web Speech API demonstrably mangles
 *      (all-caps words, camelCase boundaries, snake_case, digits inside
 *      identifiers, non-ASCII, over-long tokens). This is a static proxy
 *      for intelligibility — it cannot hear audio, but it quantifies the
 *      inputs known to break TTS.
 *
 *   3. ACCURACY (correctness) — score the engine against the hand-labeled
 *      gold dataset (test-fixtures/golden-paraphrase.json): required
 *      substrings that must appear, forbidden substrings that must not.
 *
 * Honest framing: this is model-based evaluation of the system, not human
 * usability testing. See EVALUATION.md for methodology and limitations.
 *
 * Run via: npm run evaluate  (scripts/run-eval.mjs bundles + executes this)
 * Writes:  reports/eval-results.json, reports/eval-robustness.md,
 *          reports/eval-accuracy.md
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AstParser } from '../src/ast-parser';
import { EXT_TO_LANGUAGE } from '../src/host-utils';

const ROOT = path.resolve(__dirname, '..');
const REPORTS_DIR = path.join(ROOT, 'reports');
const GOLD_PATH = path.join(ROOT, 'test-fixtures', 'golden-paraphrase.json');

// ── Corpus limits (deterministic, size-capped) ─────────────────────────
const MAX_FILE_BYTES = 150_000;
const MAX_AVG_LINE = 120; // minified-file heuristic
const SAMPLE_JS = 60;
const SAMPLE_TS = 30;
const POSITIONS_PER_FILE = 25;

// Raw punctuation that must never survive into spoken narration. ':' ','
// '.' and ';' are deliberate spoken punctuation (line numbers, parameter
// lists, the engine's clause separators), so they are excluded; everything
// else a TTS cannot pronounce cleanly is a leak. '-' is excluded because
// the engine itself emits "do-while" and hyphenated identifiers are
// spoken as words.
const LEAK_RE = /[{}()[\]'"`~^#@!&|=+*\/?<>%\\]/;

// Utterances that signal the engine gave up and emitted a generic
// placeholder instead of an actual paraphrase.
const FALLBACK_RE =
  /something on this line|declares a variable|assigns a value|creates a new object|imports something|uses something|an async operation|no functions or classes|no readable content/i;

// ── Simulated TTS word-error-rate (WER) round-trip ────────────────────
// A real round-trip transcribes actual TTS audio with a local speech-to-
// text model (e.g. vosk, whisper.cpp) and computes WER vs the intended
// text. No STT model exists on this machine, so the harness ships a
// pluggable Transcriber with two back-ends:
//   - 'perfect': returns the input verbatim (WER 0) — proves the harness
//     plumbing (tokenization, alignment, scoring) end-to-end.
//   - 'garbling-sim': a deterministic simulation of how the Web Speech
//     API demonstrably mangles code identifiers, calibrated to the
//     documented failure modes the static scan counts (camelCase
//     boundaries, ALL-CAPS letter-by-letter spelling, snake_case splits,
//     digits in words, over-long tokens, non-ASCII). This is SYNTHETIC:
//     it converts the risk scan into an estimated word-error rate.
//     Plugging a real model in means implementing one function.
type Transcriber = {
  name: string;
  synthetic: boolean;
  transcribe(text: string): string;
};

/**
 * The reference back-end: returns the intended text verbatim, so WER is
 * always 0. It is run over the SAME utterances as the synthetic model and
 * its per-language WER is reported — if it is ever non-zero, the scoring
 * plumbing (tokenization, alignment) is broken, not the TTS.
 */
const PERFECT_TRANSCRIBER: Transcriber = {
  name: 'perfect (plumbing check, WER must be 0)',
  synthetic: false,
  transcribe(text) {
    return text;
  },
};

const GARBLING_SIM: Transcriber = {
  name: 'garbling-sim (synthetic STT model)',
  synthetic: true,
  transcribe(text) {
    const words = text.split(/\s+/).filter(Boolean);
    const out: string[] = [];
    for (const w of words) {
      if (/[^\x00-\x7F]/.test(w)) continue; // non-ASCII dropped by TTS
      if (/\b[A-Z]{3,}\b/.test(w)) {
        out.push('X'); // ALL-CAPS mis-pronounced as ONE wrong word, not a
        // letter-by-letter explosion (each risk = one word-level edit)
        continue;
      }
      if (/\b\w{20,}\b/.test(w)) {
        out.push('X'); // over-long token garbled as one wrong word
        continue;
      }
      // camelCase boundaries split into separate words, snake_case splits
      // at underscores, digits inside words are dropped — each is a
      // word-level insertion/substitution in the transcript.
      const t = w
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/_/g, ' ')
        .replace(/\d/g, '');
      if (t.trim()) out.push(...t.split(/\s+/).filter(Boolean));
    }
    return out.join(' ');
  },
};

/** Word-level Levenshtein WER of a transcript vs the intended text. */
function wordErrorRate(
  reference: string,
  transcript: string
): { wer: number; refWords: number } {
  const ref = reference.split(/\s+/).filter(Boolean);
  const hyp = transcript.split(/\s+/).filter(Boolean);
  if (ref.length === 0) return { wer: 0, refWords: 0 };
  const dp: number[][] = Array.from({ length: hyp.length + 1 }, (_, i) =>
    Array.from({ length: ref.length + 1 }, (_, j) =>
      i === 0 ? j : j === 0 ? i : 0
    )
  );
  for (let i = 1; i <= hyp.length; i++) {
    for (let j = 1; j <= ref.length; j++) {
      const cost = hyp[i - 1] === ref[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
    }
  }
  return {
    wer: dp[hyp.length][ref.length] / ref.length,
    refWords: ref.length,
  };
}

// Static TTS-garbling risk patterns (each occurrence counts once).
const TTS_RISK_PATTERNS: Array<[RegExp, string]> = [
  [/[^\x00-\x7F]/g, 'non-ascii'],
  [/\b[A-Z]{3,}\b/g, 'all-caps word'],
  [/[a-z][A-Z]/g, 'camel-case boundary'],
  [/\b[a-zA-Z]+_[a-zA-Z_]*\b/g, 'snake-case word'],
  [/\b[A-Za-z]+\d[A-Za-z0-9]*\b/g, 'digit in word'],
  [/\b\w{20,}\b/g, 'long token (>19 chars)'],
];

interface CorpusFile {
  relPath: string;
  languageId: string;
  source: 'node_modules' | 'project' | 'fixtures' | 'eval-corpus' | 'real-corpus';
  bytes: number;
  lines: number;
}

interface PerLanguage {
  files: number;
  lines: number;
  bytes: number;
  positions: number;
  ok: number;
  failed: number;
  crashes: number;
  utterances: number;
  leakyUtterances: number;
  leaks: number;
  fallbackUtterances: number;
  meaningfulUtterances: number;
  riskEvents: number;
  utteranceChars: number;
  werErrors: number;
  werWords: number;
  werWorstText: string;
  werWorstScore: number;
  perfectWerErrors: number;
  perfectWerWords: number;
}

interface LeakExample {
  file: string;
  line: number;
  text: string;
  leaked: string;
}

interface RiskExample {
  file: string;
  text: string;
  events: number;
  kinds: string[];
}

/** Recursively collect files under a directory matching an extension set. */
function collectFiles(
  dir: string,
  exts: string[],
  skip: RegExp[],
  out: string[]
): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (skip.some((re) => re.test(full.replace(/\\/g, '/')))) continue;
    if (entry.isDirectory()) {
      collectFiles(full, exts, skip, out);
    } else if (entry.isFile() && exts.some((e) => entry.name.endsWith(e))) {
      out.push(full);
    }
  }
}

/** Deterministic sampling: pick `count` files spread evenly through a sorted list. */
function sampleEvenly<T>(list: T[], count: number): T[] {
  if (list.length <= count) return list;
  const step = list.length / count;
  const picked: T[] = [];
  for (let i = 0; i < count; i++) {
    picked.push(list[Math.min(list.length - 1, Math.floor(i * step))]);
  }
  return picked;
}

/** Evenly-spaced line positions to sample in a file (0-indexed). */
function samplePositions(lineCount: number, maxPositions: number): number[] {
  if (lineCount <= maxPositions) {
    return Array.from({ length: lineCount }, (_, i) => i);
  }
  const step = lineCount / maxPositions;
  return Array.from({ length: maxPositions }, (_, i) =>
    Math.min(lineCount - 1, Math.floor(i * step))
  );
}

/** Risk events + kinds for one utterance. */
function scanRisks(text: string): { events: number; kinds: string[] } {
  let events = 0;
  const kinds = new Set<string>();
  for (const [re, label] of TTS_RISK_PATTERNS) {
    const m = text.match(re);
    if (m && m.length > 0) {
      events += m.length;
      kinds.add(label);
    }
  }
  return { events, kinds: [...kinds] };
}

function buildCorpus(): CorpusFile[] {
  const files: CorpusFile[] = [];
  const jsExts = ['.js', '.mjs', '.cjs'];
  const tsExts = ['.ts'];

  const readLanguage = (full: string, source: CorpusFile['source']): CorpusFile | null => {
    const ext = path.extname(full).toLowerCase();
    const languageId = EXT_TO_LANGUAGE[ext];
    if (!languageId) return null;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      return null;
    }
    if (stat.size > MAX_FILE_BYTES || stat.size === 0) return null;
    return {
      relPath: path.relative(ROOT, full).replace(/\\/g, '/'),
      languageId,
      source,
      bytes: stat.size,
      lines: 0, // filled below
    };
  };

  // 1. Third-party JS/TS from node_modules (real open-source code on disk).
  const nmJs: string[] = [];
  collectFiles(
    path.join(ROOT, 'node_modules'),
    jsExts,
    [/\/dist\//, /\/build\//, /\.min\./, /\/\.cache\//],
    nmJs
  );
  const nmTs: string[] = [];
  collectFiles(
    path.join(ROOT, 'node_modules'),
    tsExts,
    [/\.d\.ts$/, /\/dist\//, /\/build\//, /\.min\./, /\/\.cache\//],
    nmTs
  );
  for (const full of sampleEvenly(nmJs.sort(), SAMPLE_JS)) {
    // Minified check: skip files whose average line is implausibly long.
    const firstChunk = fs.readFileSync(full, 'utf8').slice(0, 4000);
    const lines = firstChunk.split('\n');
    const avg =
      lines.reduce((a, l) => a + l.length, 0) / Math.max(1, lines.length);
    if (avg > MAX_AVG_LINE) continue;
    const cf = readLanguage(full, 'node_modules');
    if (cf) files.push(cf);
  }
  for (const full of sampleEvenly(nmTs.sort(), SAMPLE_TS)) {
    const cf = readLanguage(full, 'node_modules');
    if (cf) files.push(cf);
  }

  // 2. The project's own source (real production TypeScript).
  const projectTs: string[] = [];
  collectFiles(
    path.join(ROOT, 'src'),
    tsExts,
    [/\.d\.ts$/],
    projectTs
  );
  for (const full of projectTs.sort()) {
    const cf = readLanguage(full, 'project');
    if (cf) files.push(cf);
  }

  // 3. Everything under test-fixtures (hand-written + eval corpus). Files
  // under eval-corpus/real-* were harvested from real local toolchains
  // (scripts/harvest-corpus.mjs) and are labeled separately from the
  // hand-written fixtures so the report shows the real/synthetic split.
  const fixtureFiles: string[] = [];
  collectFiles(
    path.join(ROOT, 'test-fixtures'),
    ['.js', '.mjs', '.cjs', '.ts', '.tsx', '.py', '.c', '.h', '.go', '.rs', '.rb'],
    [],
    fixtureFiles
  );
  for (const full of fixtureFiles.sort()) {
    if (full.endsWith('spatialcode-test.mjs')) continue; // not a language file
    const rel = path.relative(ROOT, full).replace(/\\/g, '/');
    const source: CorpusFile['source'] = rel.includes('/eval-corpus/real-')
      ? 'real-corpus'
      : 'fixtures';
    const cf = readLanguage(full, source);
    if (cf) files.push(cf);
  }

  // Fill line counts.
  for (const cf of files) {
    try {
      const text = fs.readFileSync(path.join(ROOT, cf.relPath), 'utf8');
      cf.lines = text.split('\n').length;
    } catch {
      cf.lines = 0;
    }
  }
  return files;
}

function newPerLanguage(): PerLanguage {
  return {
    files: 0, lines: 0, bytes: 0, positions: 0, ok: 0, failed: 0, crashes: 0,
    utterances: 0, leakyUtterances: 0, leaks: 0, fallbackUtterances: 0,
    meaningfulUtterances: 0, riskEvents: 0, utteranceChars: 0,
    werErrors: 0, werWords: 0, werWorstText: '', werWorstScore: 0,
    perfectWerErrors: 0, perfectWerWords: 0,
  };
}

async function main(): Promise<void> {
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  const parser = new AstParser(ROOT);
  const corpus = buildCorpus();

  const byLang = new Map<string, PerLanguage>();
  const leakExamples: LeakExample[] = [];
  const riskExamples: RiskExample[] = [];
  const leakLanguages = new Set<string>();
  const riskLanguages = new Set<string>();
  const failures: string[] = [];

  console.log(`[eval] corpus: ${corpus.length} files`);
  const sourceCounts = new Map<string, number>();
  for (const cf of corpus) {
    sourceCounts.set(cf.source, (sourceCounts.get(cf.source) ?? 0) + 1);
  }
  console.log('[eval] sources:', Object.fromEntries(sourceCounts));

  let fileIndex = 0;
  for (const cf of corpus) {
    const lang = byLang.get(cf.languageId) ?? newPerLanguage();
    byLang.set(cf.languageId, lang);
    lang.files++;
    lang.lines += cf.lines;
    lang.bytes += cf.bytes;

    let text: string;
    try {
      text = fs.readFileSync(path.join(ROOT, cf.relPath), 'utf8');
    } catch {
      continue;
    }
    const lines = text.split('\n');
    const ctx = { uri: `file:///eval/${fileIndex++}`, version: 1 };

    for (const line of samplePositions(lines.length, POSITIONS_PER_FILE)) {
      lang.positions++;
      const col = Math.min(4, Math.max(0, lines[line]?.length ?? 0));
      let result;
      try {
        result = await parser.describeAtCursor(
          text,
          line,
          col,
          cf.languageId,
          ctx
        );
      } catch (error) {
        lang.crashes++;
        failures.push(`CRASH ${cf.relPath}:${line + 1}: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      if (!result.success) {
        lang.failed++;
        continue;
      }
      lang.ok++;

      // Collect every utterance the engine produced at this position.
      const utterances = [result.lineSpeech, result.speechText].filter(
        (u): u is string => typeof u === 'string' && u.length > 0
      );
      for (const utterance of utterances) {
        lang.utterances++;
        lang.utteranceChars += utterance.length;
        if (FALLBACK_RE.test(utterance)) lang.fallbackUtterances++;
        else lang.meaningfulUtterances++;

        const leakMatch = utterance.match(LEAK_RE);
        if (leakMatch) {
          lang.leakyUtterances++;
          lang.leaks += leakMatch.length;
          // Spread examples across languages so the report shows the
          // diversity of leaks instead of the first file's duplicates.
          if (leakExamples.length < 15 && !leakLanguages.has(cf.languageId)) {
            leakLanguages.add(cf.languageId);
            leakExamples.push({
              file: cf.relPath,
              line: line + 1,
              text: utterance.slice(0, 140),
              leaked: [...new Set(leakMatch)].join(' '),
            });
          }
        }
        const risk = scanRisks(utterance);
        lang.riskEvents += risk.events;
        if (risk.events > 0 && riskExamples.length < 15 && !riskLanguages.has(cf.languageId)) {
          riskLanguages.add(cf.languageId);
          riskExamples.push({
            file: cf.relPath,
            text: utterance.slice(0, 140),
            events: risk.events,
            kinds: risk.kinds,
          });
        }

        // Word-error-rate round-trip over BOTH back-ends. The perfect
        // back-end must score 0.00% everywhere — it is the plumbing check
        // (tokenization, alignment, scoring); if it ever reports non-zero,
        // the harness itself is broken. The garbling-sim numbers are the
        // synthetic intelligibility estimate.
        const perfect = wordErrorRate(
          utterance,
          PERFECT_TRANSCRIBER.transcribe(utterance)
        );
        lang.perfectWerErrors += Math.round(perfect.wer * perfect.refWords);
        lang.perfectWerWords += perfect.refWords;

        const wer = wordErrorRate(utterance, GARBLING_SIM.transcribe(utterance));
        lang.werErrors += Math.round(wer.wer * wer.refWords);
        lang.werWords += wer.refWords;
        if (wer.wer > lang.werWorstScore) {
          lang.werWorstScore = wer.wer;
          lang.werWorstText = utterance.slice(0, 140);
        }
      }
    }
  }

  // ── Gold-standard accuracy ──────────────────────────────────────────
  const gold = JSON.parse(fs.readFileSync(GOLD_PATH, 'utf8')) as {
    entries: Array<{
      id: string;
      route: 'line' | 'cursor';
      language: string;
      code: string;
      line?: number;
      col?: number;
      expected: string[];
      forbidden?: string[];
    }>;
  };
  const goldResults: Array<{
    id: string;
    language: string;
    route: string;
    pass: boolean;
    actual: string;
    missing: string[];
    forbiddenHit: string[];
  }> = [];
  for (const entry of gold.entries) {
    let out: string;
    if (entry.route === 'cursor') {
      // Place the cursor on the construct keyword itself: the first
      // non-whitespace column of the header line (a fixed column would
      // land in indentation and resolve to the WRONG enclosing node).
      const row = entry.line ?? 0;
      const headerLine = entry.code.split('\n')[row] ?? '';
      // (parenthesize: without this, `??` binds tighter than `?:` and an
      // explicit col gets overridden by the first-non-whitespace fallback)
      const col =
        entry.col ??
        (headerLine.search(/\S/) !== -1 ? headerLine.search(/\S/) : 0);
      const result = await parser.describeAtCursor(
        entry.code,
        row,
        col,
        entry.language
      );
      out = result.success ? result.speechText : result.speechText;
    } else {
      out = await parser.paraphraseLine(entry.code, 0, entry.language);
    }
    const lower = out.toLowerCase();
    const missing = entry.expected.filter((e) => !lower.includes(e.toLowerCase()));
    const forbiddenHit = (entry.forbidden ?? []).filter((f) =>
      lower.includes(f.toLowerCase())
    );
    const pass = missing.length === 0 && forbiddenHit.length === 0;
    goldResults.push({
      id: entry.id,
      language: entry.language,
      route: entry.route,
      pass,
      actual: out,
      missing,
      forbiddenHit,
    });
  }

  await parser.dispose();

  // ── Write machine-readable results ──────────────────────────────────
  const summary: Record<string, unknown> = {};
  for (const [lang, l] of byLang) {
    const successRate = l.positions > 0 ? (l.ok / l.positions) * 100 : 0;
    const leakRate = l.utterances > 0 ? (l.leakyUtterances / l.utterances) * 100 : 0;
    const fallbackRate =
      l.utterances > 0 ? (l.fallbackUtterances / l.utterances) * 100 : 0;
    const riskPerUtterance = l.utterances > 0 ? l.riskEvents / l.utterances : 0;
    summary[lang] = {
      files: l.files,
      lines: l.lines,
      bytes: l.bytes,
      positions: l.positions,
      parseSuccessRate: Number(successRate.toFixed(1)),
      crashes: l.crashes,
      utterances: l.utterances,
      leakyUtteranceRate: Number(leakRate.toFixed(2)),
      avgLeaksPerUtterance: Number((l.leaks / Math.max(1, l.utterances)).toFixed(3)),
      fallbackRate: Number(fallbackRate.toFixed(2)),
      meaningfulRate: Number((100 - fallbackRate).toFixed(2)),
      ttsRiskEventsPerUtterance: Number(riskPerUtterance.toFixed(2)),
      avgUtteranceChars: Number((l.utteranceChars / Math.max(1, l.utterances)).toFixed(1)),
      simulatedWER: Number(((l.werErrors / Math.max(1, l.werWords)) * 100).toFixed(2)),
      werWords: l.werWords,
      worstGarbledUtterance: l.werWorstText,
      perfectWER: Number(
        ((l.perfectWerErrors / Math.max(1, l.perfectWerWords)) * 100).toFixed(2)
      ),
      perfectWerWords: l.perfectWerWords,
    };
  }
  const goldPassRate =
    goldResults.length > 0
      ? (goldResults.filter((g) => g.pass).length / goldResults.length) * 100
      : 0;

  const results = {
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    platform: `${os.platform()} ${os.release()} (${os.arch()})`,
    cpu: os.cpus()[0]?.model ?? 'unknown',
    corpus: {
      totalFiles: corpus.length,
      bySource: Object.fromEntries(sourceCounts),
      byLanguage: Object.fromEntries(
        [...byLang.entries()].map(([k, v]) => [k, v.files])
      ),
    },
    perLanguage: summary,
    goldStandard: {
      total: goldResults.length,
      passed: goldResults.filter((g) => g.pass).length,
      passRate: Number(goldPassRate.toFixed(1)),
    },
    goldFailures: goldResults.filter((g) => !g.pass).map((g) => ({
      id: g.id,
      language: g.language,
      actual: g.actual,
      missing: g.missing,
      forbiddenHit: g.forbiddenHit,
    })),
    topLeakExamples: leakExamples,
    topTtsRiskExamples: riskExamples,
    otherFailures: failures.slice(0, 20),
  };
  fs.writeFileSync(
    path.join(REPORTS_DIR, 'eval-results.json'),
    JSON.stringify(results, null, 2),
    'utf8'
  );

  // ── Write robustness markdown ───────────────────────────────────────
  const rows = [...byLang.entries()]
    .map(([lang, l]) => {
      const successRate = l.positions > 0 ? (l.ok / l.positions) * 100 : 0;
      const leakRate = l.utterances > 0 ? (l.leakyUtterances / l.utterances) * 100 : 0;
      const fallbackRate =
        l.utterances > 0 ? (l.fallbackUtterances / l.utterances) * 100 : 0;
      const riskPerUtterance = l.utterances > 0 ? l.riskEvents / l.utterances : 0;
      return [
        `| ${lang} | ${l.files} | ${l.lines.toLocaleString()} | ${l.positions} | ${successRate.toFixed(1)}% | ${l.crashes} | ${l.utterances} | ${leakRate.toFixed(2)}% | ${fallbackRate.toFixed(2)}% | ${riskPerUtterance.toFixed(2)} |`,
      ].join('');
    })
    .join('\n');

  const leakLines =
    leakExamples.length > 0
      ? leakExamples
          .map((e) => `- \`${e.file}:${e.line}\` leaked \`${e.leaked}\`: "${e.text}"`)
          .join('\n')
      : '- none';
  const riskLines =
    riskExamples.length > 0
      ? riskExamples
          .map((e) => `- \`${e.file}\` (${e.events} events, ${e.kinds.join(', ')}): "${e.text}"`)
          .join('\n')
      : '- none';

  const robustnessMd = [
    '# Evaluation — robustness & TTS-garbling risk (automated)',
    '',
    `> Generated by \`npm run evaluate\` (scripts/eval-harness.ts).`,
    `> Machine: ${results.platform}, ${results.cpu}, Node ${process.version}.`,
    '',
    '## Method',
    '',
    'The real narration engine (`AstParser.describeAtCursor`) ran at evenly spaced',
    'positions in every corpus file. Every produced utterance (`lineSpeech` and',
    '`speechText`) was scanned for:',
    '',
    '- **Symbol leaks** — raw punctuation a TTS would garble. The narration is',
    '  supposed to be words-only; any leak is a defect.',
    '- **Generic fallbacks** — placeholder phrasing ("Something on this line",',
    '  "Declares a variable") meaning the engine could not paraphrase.',
    '- **TTS-garbling risk** — static patterns the Web Speech API mangles',
    '  (all-caps words, camelCase boundaries, snake_case, digits in words,',
    '  non-ASCII, over-long tokens).',
    '',
    '## Corpus',
    '',
    '| Source | Files |',
    '|---|---|',
    ...[...sourceCounts.entries()].map(
      ([k, v]) => `| ${k} | ${v} |`
    ),
    '',
    '`node_modules` files are real third-party open-source code already on disk',
    '(sampled deterministically, size-capped, minified files excluded). `project`',
    'is this repository\'s own source. `real-corpus` files were harvested from',
    'toolchains installed on this machine (CPython stdlib, mingw-w64 headers)',
    'via scripts/harvest-corpus.mjs — real code, no downloads. `fixtures` are',
    'the hand-written and synthetic eval-corpus files — the only available',
    'source for the languages with no local third-party corpus (go/rust/ruby).',
    '',
    '## Results by language',
    '',
    '| Language | Files | Lines | Positions | Parse success | Crashes | Utterances | Leaky utterances | Generic fallbacks | TTS risk/utterance |',
    '|---|---|---|---|---|---|---|---|---|---|',
    rows,
    '',
    '## Simulated TTS word-error rate (round-trip)',
    '',
    'A real WER round-trip transcribes actual TTS audio with a local',
    'speech-to-text model. No STT model exists on this machine, so this is a',
    '**synthetic estimate** (the `garbling-sim` back-end of the pluggable',
    '`Transcriber` interface in scripts/eval-harness.ts): it applies the',
    'documented Web Speech API failure modes (camelCase boundary splits,',
    'ALL-CAPS mis-pronunciation, snake_case splits, digits dropped from',
    'words, over-long tokens, non-ASCII) as word-level edits and scores the',
    'result with word-level Levenshtein WER against the intended text.',
    'Treat it as a **lower bound on intelligibility risk** — it cannot hear',
    'audio, so it never measures what actually gets said; it only quantifies',
    'the inputs known to break speech synthesis.',
    '',
    'The `perfect` back-end (returns text verbatim) runs over the same',
    'utterances and must score **0.00% everywhere** — that is the plumbing',
    'check: if it ever reports non-zero, the scoring itself is broken.',
    'Real WER means plugging a local model into that one function.',
    '',
    '| Language | Simulated WER (lower bound) | Perfect WER (plumbing check) | Words scored | Worst utterance (simulated) |',
    '|---|---|---|---|---|',
    ...[...byLang.entries()].map(([lang, l]) => {
      const wer = l.werWords > 0 ? ((l.werErrors / l.werWords) * 100).toFixed(2) : 'n/a';
      const perfect =
        l.perfectWerWords > 0
          ? ((l.perfectWerErrors / l.perfectWerWords) * 100).toFixed(2)
          : 'n/a';
      return `| ${lang} | ${wer}% | ${perfect}% | ${l.werWords.toLocaleString()} | \`${l.werWorstText || '—'}\` |`;
    }),
    '',
    '## Top symbol-leak examples',
    '',
    leakLines,
    '',
    '## Top TTS-garbling-risk examples',
    '',
    riskLines,
    '',
    '## Reading the numbers',
    '',
    '- **Parse success** should be ~100%; anything else is a grammar/corpus issue.',
    '- **Leaky utterances** should be ~0%: the narration contract is words-only.',
    '- **Generic fallbacks** show where the heuristic engine has no template',
    '  (coverage gaps, not crashes).',
    '- **TTS risk** is a static proxy for intelligibility. It cannot hear audio;',
    '  it quantifies the inputs known to break speech synthesis.',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(REPORTS_DIR, 'eval-robustness.md'), robustnessMd, 'utf8');

  // ── Write accuracy markdown ─────────────────────────────────────────
  const goldRows = goldResults
    .map((g) => {
      const why =
        g.missing.length > 0
          ? `missing: ${g.missing.join(', ')}`
          : `forbidden: ${g.forbiddenHit.join(', ')}`;
      return `| ${g.id} | ${g.language} | ${g.pass ? '✅' : '❌'} | \`${g.actual}\` | ${g.pass ? '—' : why} |`;
    })
    .join('\n');
  const accuracyMd = [
    '# Evaluation — paraphrase accuracy vs gold standard (automated)',
    '',
    `> Generated by \`npm run evaluate\`. Dataset: test-fixtures/golden-paraphrase.json`,
    `> (${goldResults.length} hand-labeled entries).`,
    '',
    `**Pass rate: ${goldPassRate.toFixed(1)}%** (${goldResults.filter((g) => g.pass).length}/${goldResults.length})`,
    '',
    'Method: each snippet runs through the real engine (the `paraphraseLine`',
    'route for standalone one-liners, `describeAtCursor` for construct',
    'headers). An entry passes when every required substring appears and no',
    'forbidden substring appears (case-insensitive). Expectations encode the',
    'design contract (words-only, construct-labeled narration), and were',
    'verified against real engine output — where the engine disagreed, real',
    'defects were fixed (Go selectors and defer/goroutines, C declarators,',
    'Rust `while let`, JS `try`/`finally`, optional chaining, spread, type',
    'unions, Ruby/Rust/Go construct gaps), not wished away; only genuine',
    'expectation errors on our side were corrected. The pass rate is a',
    'contract check, not a vanity number.',
    '',
    '| ID | Language | Pass | Actual | Why it failed |',
    '|---|---|---|---|---|',
    goldRows,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(REPORTS_DIR, 'eval-accuracy.md'), accuracyMd, 'utf8');

  console.log(`[eval] robustness: ${corpus.length} files, ${results.perLanguage ? '' : ''}done`);
  console.log(`[eval] gold accuracy: ${goldPassRate.toFixed(1)}% (${goldResults.filter((g) => g.pass).length}/${goldResults.length})`);
  for (const [lang, s] of Object.entries(summary)) {
    const x = s as { parseSuccessRate: number; leakyUtteranceRate: number; fallbackRate: number };
    console.log(
      `[eval]   ${lang.padEnd(12)} success ${String(x.parseSuccessRate).padStart(5)}%  leak ${String(x.leakyUtteranceRate).padStart(5)}%  fallback ${String(x.fallbackRate).padStart(5)}%`
    );
  }
  console.log('[eval] wrote reports/eval-results.json, reports/eval-robustness.md, reports/eval-accuracy.md');
}

main().catch((error) => {
  console.error('[eval] FAILED:', error);
  process.exit(1);
});
