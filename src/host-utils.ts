/**
 * SpatialCode — host-side pure utilities.
 *
 * The deterministic, dependency-light helpers that the extension host wires
 * together in `extension.ts`. Everything in this file is a pure function of
 * its inputs (no vscode runtime, no DOM, no audio), which is what makes it
 * unit-testable without a live VS Code instance.
 */

import type { IncrementalEdit } from './ast-parser';
import type { ConstructInfo, Verbosity } from './types';

/**
 * Debounce helper: ensures a function isn't called too frequently.
 * Used to throttle cursor-triggered AST parsing during rapid cursor movement.
 */
export function debounce<A extends unknown[]>(
  fn: (...args: A) => void,
  delayMs: number
): (...args: A) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args: A) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delayMs);
  };
}

/**
 * Structural subset of `vscode.TextDocumentContentChangeEvent`, kept local so
 * this module stays free of the vscode runtime and trivially testable. The
 * real vscode event is structurally assignable to this shape.
 */
export interface ContentChangeLike {
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
  rangeOffset: number;
  rangeLength: number;
  text: string;
}

/**
 * Convert a VS Code content change into a tree-sitter incremental-edit
 * descriptor. Offsets are UTF-16 code units; for the pure-ASCII documents
 * the parser's incremental path accepts, these equal byte offsets exactly.
 */
export function contentChangeToEdit(change: ContentChangeLike): IncrementalEdit {
  const parts = change.text.split('\n');
  // End position of the inserted text in the NEW document: a single line
  // extends the current line, multiple lines bump the row count.
  const newEndPosition =
    parts.length === 1
      ? {
          row: change.range.start.line,
          column: change.range.start.character + parts[0].length,
        }
      : {
          row: change.range.start.line + parts.length - 1,
          column: parts[parts.length - 1].length,
        };
  return {
    startIndex: change.rangeOffset,
    oldEndIndex: change.rangeOffset + change.rangeLength,
    newEndIndex: change.rangeOffset + change.text.length,
    startPosition: {
      row: change.range.start.line,
      column: change.range.start.character,
    },
    oldEndPosition: {
      row: change.range.end.line,
      column: change.range.end.character,
    },
    newEndPosition,
  };
}

/**
 * GPS narration: compare the previous and current construct stacks to
 * detect what the cursor entered/left, then build a spoken announcement
 * that sounds like a person explaining the code, respecting verbosity.
 *
 *   whisper  → never narrate (tones only)
 *   standard → announce entering/leaving functions, classes and loops
 *   detailed → announce every scope change
 *
 * Entered constructs use their rich `detail` sentence, e.g.
 *   "Now inside the function fetchData, which takes 2 parameters: url,
 *   options, and returns the parsed list."
 * Exited constructs get a short, natural closer:
 *   "That's the end of the function fetchData."
 *
 * Returns whether to narrate and the exact text to speak.
 */
export function buildNarration(
  oldStack: ConstructInfo[],
  newStack: ConstructInfo[],
  verbosity: Verbosity,
  scopeDepth: number
): { narrate: boolean; text: string } {
  if (verbosity === 'whisper') {
    return { narrate: false, text: '' };
  }

  // Common prefix = constructs the cursor is still inside
  let common = 0;
  while (
    common < oldStack.length &&
    common < newStack.length &&
    oldStack[common].label === newStack[common].label &&
    oldStack[common].name === newStack[common].name &&
    oldStack[common].family === newStack[common].family &&
    oldStack[common].line === newStack[common].line
  ) {
    common++;
  }
  const exited = oldStack.slice(common).reverse(); // nearest first
  const entered = newStack.slice(common);

  if (exited.length === 0 && entered.length === 0) {
    return { narrate: false, text: '' };
  }

  const isAnnounced = (c: ConstructInfo): boolean =>
    verbosity === 'detailed' ||
    c.family === 'function' ||
    c.family === 'class' ||
    c.family === 'loop';

  // Natural closers for what the cursor left. Exit announcements carry the
  // same rich description as entry ("That's the end of the function
  // fetchData, which takes 2 parameters..."), so leaving a construct
  // recaps what it was instead of naming it bare.
  const parts: string[] = [];
  for (const c of exited) {
    if (isAnnounced(c)) {
      parts.push(`That's the end of ${c.detail}.`);
    }
  }
  // Rich descriptions for what the cursor entered.
  for (const c of entered) {
    if (isAnnounced(c)) {
      parts.push(`Now inside ${c.detail}.`);
    }
  }

  if (parts.length === 0) {
    return { narrate: false, text: '' };
  }

  // Depth only added in 'detailed' mode, phrased like a person.
  const base = parts.join(' ');
  if (verbosity === 'detailed') {
    const at = scopeDepth === 0 ? 'at the top level' : `at nesting depth ${scopeDepth}`;
    return { narrate: true, text: `${base} ${at}.` };
  }
  return { narrate: true, text: base };
}

/** Map a file extension to a VS Code language ID (for the codebase tour). */
export const EXT_TO_LANGUAGE: Record<string, string> = {
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.ts': 'typescript',
  '.tsx': 'typescriptreact',
  '.py': 'python',
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.cxx': 'cpp',
  '.hpp': 'cpp',
  '.go': 'go',
  '.rs': 'rust',
  '.rb': 'ruby',
};
