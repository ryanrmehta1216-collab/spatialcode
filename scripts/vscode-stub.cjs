'use strict';

/**
 * Minimal stand-in for the 'vscode' module.
 *
 * src/ast-parser.ts imports `vscode` at the top level, but at runtime it
 * only ever touches `vscode.Uri` (in the constructor, to build the WASM
 * path). When we bundle AstParser into a standalone Node process for the
 * empirical metrics suite (scripts/generate-metrics.ts), this stub lets
 * esbuild resolve the bare `vscode` import without VS Code present.
 *
 * Everything else imported from 'vscode' in src/*.ts is type-only and is
 * erased at bundle time, so Uri is the only runtime surface needed.
 */

const nodePath = require('path');

function fsPathOf(base, ...segments) {
  const basePath = typeof base === 'string' ? base : base.fsPath;
  return nodePath.join(basePath, ...segments);
}

const Uri = {
  file(value) {
    const p = String(value);
    return { fsPath: p, scheme: 'file', toString: () => p };
  },
  joinPath(base, ...segments) {
    const p = fsPathOf(base, ...segments);
    return { fsPath: p, scheme: 'file', toString: () => p };
  },
};

module.exports = { Uri };
