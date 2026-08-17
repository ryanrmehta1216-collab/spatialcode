/**
 * SpatialCode — Evaluation Harness Runner
 * ========================================
 *
 * One-command entry point for the automated evaluation suite
 * (`npm run evaluate`), mirroring scripts/run-metrics.mjs:
 *
 *   1. Runs scripts/copy-wasm.mjs so the tree-sitter WASM grammars live in
 *      dist/wasm exactly as they do in a production install.
 *   2. Bundles scripts/eval-harness.ts with esbuild for plain Node:
 *        - web-tree-sitter is redirected to its CommonJS build (same plugin
 *          esbuild.js uses — its ESM bootstrap breaks under CJS).
 *        - the bare `vscode` import inside src/ast-parser.ts is resolved to
 *          scripts/vscode-stub.cjs so the real engine can run standalone.
 *   3. Executes the bundle, which writes reports/eval-results.json,
 *      reports/eval-robustness.md and reports/eval-accuracy.md.
 */

import esbuild from 'esbuild';
import { execFileSync } from 'child_process';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

// ── 1. WASM grammars → dist/wasm (production layout) ────────────────────
execFileSync(process.execPath, [join(__dirname, 'copy-wasm.mjs')], { stdio: 'inherit' });

// ── 2. Bundle ───────────────────────────────────────────────────────────
const webTreeSitterCjsPlugin = {
  name: 'web-tree-sitter-cjs',
  setup(build) {
    build.onResolve({ filter: /^web-tree-sitter$/ }, () => ({
      path: join(root, 'node_modules', 'web-tree-sitter', 'web-tree-sitter.cjs'),
    }));
  },
};

const vscodeStubPlugin = {
  name: 'vscode-stub',
  setup(build) {
    build.onResolve({ filter: /^vscode$/ }, () => ({
      path: join(__dirname, 'vscode-stub.cjs'),
    }));
  },
};

const outfile = join(root, 'out', 'eval-harness.cjs');
await esbuild.build({
  entryPoints: [join(__dirname, 'eval-harness.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: ['node18'],
  outfile,
  logLevel: 'info',
  plugins: [webTreeSitterCjsPlugin, vscodeStubPlugin],
});

// ── 3. Execute ──────────────────────────────────────────────────────────
execFileSync(process.execPath, [outfile], { stdio: 'inherit' });
