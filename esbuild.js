/**
 * Esbuild Build Configuration - SpatialCode
 *
 * Builds two separate bundles:
 *   1. Extension Host (dist/extension.js) - Node.js runtime
 *      - Handles cursor tracking, document access, and AST parsing
 *      - External dependency: vscode (provided by VS Code runtime)
 *
 *   2. Hidden Webview (dist/webview/index.js) - Browser runtime
 *      - Web Audio API DSP engine for spatial audio synthesis
 *      - Runs in the webview's browser context
 *
 * Post-build: Copies tree-sitter WASM files to dist/wasm/
 */

const esbuild = require('esbuild');
const { execSync } = require('child_process');
const path = require('path');

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

/**
 * Force web-tree-sitter to its CommonJS build when bundling.
 *
 * web-tree-sitter v0.26+ is an ESM-first package ("type": "module") that
 * ships dual builds:
 *   - web-tree-sitter.js  (ESM build) — calls `createRequire(import.meta.url)`
 *     at module load time.
 *   - web-tree-sitter.cjs (CJS build)  — uses `__dirname`, no import.meta.
 *
 * When esbuild bundles the ESM build into our CJS extension host, it emits a
 * stub `var import_meta = {};` because CJS has no real import.meta. The
 * package then calls `createRequire(import_meta.url)` → `undefined`, and Node
 * throws:
 *
 *   "The argument 'filename' must be a file URL object, file URL string, or
 *    absolute path string. Received undefined"
 *
 * ...during module bootstrap — BEFORE the `wasmBinary` init option (which
 * would otherwise work) is even consulted.
 *
 * This plugin redirects the bare `web-tree-sitter` import to the explicit
 * `.cjs` file, which bundles cleanly under format:'cjs' and has no
 * import.meta usage at all.
 */
const webTreeSitterCjsPlugin = {
  name: 'web-tree-sitter-cjs',

  setup(build) {
    build.onResolve({ filter: /^web-tree-sitter$/ }, (args) => {
      return {
        path: path.join(__dirname, 'node_modules', 'web-tree-sitter', 'web-tree-sitter.cjs'),
      };
    });
  },
};

/**
 * Custom esbuild plugin for VS Code problem matcher output.
 */
const esbuildProblemMatcherPlugin = {
  name: 'esbuild-problem-matcher',

  setup(build) {
    build.onStart(() => {
      console.log(`[build] 🏗️  Building ${build.initialOptions.outfile || 'bundle'}...`);
    });
    build.onEnd((result) => {
      result.errors.forEach(({ text, location }) => {
        console.error(`✘ [ERROR] ${text}`);
        if (location) {
          console.error(`    ${location.file}:${location.line}:${location.column}:`);
        }
      });
      if (result.errors.length === 0) {
        console.log(`[build] ✅ Build complete: ${build.initialOptions.outfile || 'bundle'}`);
      }
    });
  },
};

/**
 * Run the WASM copy script after building.
 *
 * Fatal: the extension is useless without its grammar files, and a package
 * that ships without them breaks for every user at runtime. copy-wasm.mjs
 * exits non-zero on any missing/failed grammar, so a failure here must stop
 * the build instead of warning and shipping a broken extension.
 */
function copyWasmFiles() {
  const copyScript = path.join(__dirname, 'scripts', 'copy-wasm.mjs');
  console.log('[build] 📦 Copying WASM files...');
  execSync(`node "${copyScript}"`, { stdio: 'inherit' });
}

async function main() {
  // ═══════════════════════════════════════════════════════════════════
  //  BUILD 1: Extension Host (Node.js)
  // ═══════════════════════════════════════════════════════════════════
  const extensionCtx = await esbuild.context({
    entryPoints: ['src/extension.ts'],
    bundle: true,
    format: 'cjs',
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: 'node',
    target: ['node20'],
    outfile: 'dist/extension.js',
    external: ['vscode'],
    logLevel: 'silent',
    plugins: [
      esbuildProblemMatcherPlugin,
      // Critical: bundle the CJS build of web-tree-sitter so its ESM
      // bootstrap code (createRequire(import.meta.url)) is never included.
      webTreeSitterCjsPlugin,
    ],
  });

  // ═══════════════════════════════════════════════════════════════════
  //  BUILD 2: Hidden Webview Audio DSP (Browser)
  // ═══════════════════════════════════════════════════════════════════
  const webviewCtx = await esbuild.context({
    entryPoints: ['src/webview/index.ts'],
    bundle: true,
    format: 'iife',
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: 'browser',
    target: ['chrome100', 'firefox100', 'safari15'],
    outfile: 'dist/webview/index.js',
    logLevel: 'silent',
    plugins: [
      esbuildProblemMatcherPlugin,
    ],
  });

  // ═══════════════════════════════════════════════════════════════════
  //  BUILD EXECUTION
  // ═══════════════════════════════════════════════════════════════════

  if (watch) {
    // Watch mode: rebuild on file changes
    console.log('[build] 👀 Watch mode enabled');
    await Promise.all([
      extensionCtx.watch(),
      webviewCtx.watch(),
    ]);
    console.log('[build] 👀 Watching for changes...');
  } else {
    // Production/dev build
    await Promise.all([
      extensionCtx.rebuild(),
      webviewCtx.rebuild(),
    ]);

    // Clean up contexts
    await Promise.all([
      extensionCtx.dispose(),
      webviewCtx.dispose(),
    ]);

    // Copy WASM files after build
    copyWasmFiles();

    console.log('[build] ✅ SpatialCode build complete');
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
