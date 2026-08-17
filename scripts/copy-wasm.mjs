/**
 * WASM Copy Script - SpatialCode
 *
 * Copies the necessary tree-sitter WebAssembly files from node_modules
 * into the dist/wasm/ directory so they can be loaded at runtime by the
 * extension host.
 *
 * All source files are from the @cursorless/tree-sitter-wasms package,
 * except for tree-sitter.wasm which comes from web-tree-sitter.
 *
 * NOTE: We intentionally use @cursorless/tree-sitter-wasms (NOT the original
 * tree-sitter-wasms package) because it ships grammar WASM files built with
 * a modern tree-sitter CLI (^0.26.x, ABI 15, `dylink.0` section). The original
 * tree-sitter-wasms@0.1.x grammars are built with tree-sitter-cli 0.20.x
 * (old `dylink` section, ABI 13), which web-tree-sitter 0.26.x silently
 * rejects with an EMPTY error message when Language.load() parses them.
 *
 * Supported Languages:
 *   Python, C, JavaScript, TypeScript, TSX, Go, Rust, Ruby
 */

import { copyFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const projectRoot = join(__dirname, '..');
const wasmDest = join(projectRoot, 'dist', 'wasm');

// ── Core tree-sitter runtime (file is named web-tree-sitter.wasm in the package) ─
const treeSitterCoreWasm = {
  name: 'tree-sitter.wasm',
  source: join(projectRoot, 'node_modules', 'web-tree-sitter', 'web-tree-sitter.wasm'),
};

// ── Language grammar WASM files ─────────────────────────────────────────
const languageWasms = [
  { name: 'tree-sitter-python.wasm',    lang: 'Python' },
  { name: 'tree-sitter-c.wasm',         lang: 'C' },
  { name: 'tree-sitter-javascript.wasm', lang: 'JavaScript' },
  { name: 'tree-sitter-typescript.wasm', lang: 'TypeScript' },
  { name: 'tree-sitter-tsx.wasm',        lang: 'TSX' },
  { name: 'tree-sitter-go.wasm',         lang: 'Go' },
  { name: 'tree-sitter-rust.wasm',       lang: 'Rust' },
  { name: 'tree-sitter-ruby.wasm',       lang: 'Ruby' },
].map(({ name, lang }) => ({
  name,
  lang,
  source: join(projectRoot, 'node_modules', '@cursorless', 'tree-sitter-wasms', 'out', name),
}));

function copyWasmFiles() {
  console.log('[copy-wasm] Copying tree-sitter WASM files...');

  // Ensure destination directory exists
  if (!existsSync(wasmDest)) {
    mkdirSync(wasmDest, { recursive: true });
    console.log(`[copy-wasm] Created directory: ${wasmDest}`);
  }

  // Combine core + language files
  const allFiles = [treeSitterCoreWasm, ...languageWasms];

  let copied = 0;
  let errors = 0;

  for (const file of allFiles) {
    if (!existsSync(file.source)) {
      console.warn(`[copy-wasm] WARNING: ${file.lang ?? 'Core'} not found: ${file.source}`);
      console.warn(`[copy-wasm] Run 'npm install' if this is the first build.`);
      errors++;
      continue;
    }

    const dest = join(wasmDest, file.name);
    try {
      copyFileSync(file.source, dest);
      console.log(`[copy-wasm]   ✓ ${file.name}`);
      copied++;
    } catch (err) {
      console.error(`[copy-wasm] ERROR: Failed to copy ${file.name}:`, err);
      errors++;
    }
  }

  console.log(`[copy-wasm] Done: ${copied} files copied, ${errors} errors`);
  return errors;
}

const errors = copyWasmFiles();
if (errors > 0) {
  // Fail loudly: the extension cannot parse anything without its grammars.
  // A build that silently ships without them would be broken for every user.
  console.error('[copy-wasm] FAILED: one or more WASM grammars could not be copied.');
  process.exit(1);
}
