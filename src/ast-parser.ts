/**
 * AST Parser Module - SpatialCode
 *
 * Handles real-time parsing of code using web-tree-sitter WASM with
 * support for multiple languages. Calculates AST scope depth at cursor
 * positions for spatial audio mapping.
 *
 * Architecture:
 * - Runs in the extension host (Node.js context)
 * - Uses web-tree-sitter with pre-compiled WASM grammars
 * - Generic parser registry for any number of languages
 * - Maps cursor positions to AST node depths for audio cues
 *
 * Supported Languages:
 *   Python, C/C++, JavaScript, TypeScript/TSX, Go, Rust, Ruby
 */

import * as vscode from 'vscode';
import * as TreeSitter from 'web-tree-sitter';
import * as fs from 'fs';
import * as path from 'path';
import type {
  ConstructInfo,
  OutlineEntry,
  ReadSegment,
  SupportedLanguage,
} from './types';

// ───────────────────────────────────────────────────────────────────────────
//  Incremental-parse context (shared with the extension host)
// ───────────────────────────────────────────────────────────────────────────

/**
 * A tree-sitter incremental edit descriptor. The extension host computes
 * these from VS Code document changes (see contentChangeToEdit in
 * extension.ts) and passes them via ParseContext so the parser can re-use
 * the previous tree instead of re-parsing the whole file.
 */
export interface IncrementalEdit {
  /** Byte offset of the edit start in the OLD text. */
  startIndex: number;
  /** Byte offset of the edit end in the OLD text. */
  oldEndIndex: number;
  /** Byte offset of the edit end in the NEW text. */
  newEndIndex: number;
  startPosition: { row: number; column: number };
  oldEndPosition: { row: number; column: number };
  newEndPosition: { row: number; column: number };
}

/**
 * Optional context that enables incremental parsing: the document's URI,
 * its current version, and (when it changed since the last parse) the
 * edits that produced this version.
 */
export interface ParseContext {
  uri: string;
  version: number;
  edits?: IncrementalEdit[];
}

/** Cache entry: one document's most recent parse tree. */
interface DocTreeEntry {
  grammarId: SupportedLanguage;
  version: number;
  tree: TreeSitter.Tree;
  /** Normalized text at parse time — used to verify edit safety. */
  text: string;
  /** Cached purity flags so the incremental path avoids re-scanning the
   *  whole previous text on every keystroke (see treeFor). */
  ascii: boolean;
  lfOnly: boolean;
}

// ───────────────────────────────────────────────────────────────────────────
//  Local type for tree-sitter syntax node traversal
//  (avoids depending on web-tree-sitter's full type surface)
// ───────────────────────────────────────────────────────────────────────────

interface SyntaxNode {
  type: string;
  parent: SyntaxNode | null;
  text: string;
  startPosition: { row: number; column: number };
  endPosition: { row: number; column: number };
  namedChildren: SyntaxNode[];
  childForFieldName(fieldName: string): SyntaxNode | null;
  namedDescendantForPosition(pos: {
    row: number;
    column: number;
  }): SyntaxNode;
}

/**
 * web-tree-sitter's public typings expose rootNode with a shape that
 * doesn't match the traversal surface used here, so every tree-walking
 * site needs this widening cast. It is centralized in ONE helper (with
 * the reason) instead of being scattered across seven call sites.
 */
function rootNodeOf(tree: TreeSitter.Tree): SyntaxNode {
  return tree.rootNode as unknown as SyntaxNode;
}

/** True when text is pure ASCII — the only case where UTF-16 offsets (VS
 * Code) equal byte offsets (tree-sitter), making incremental edits safe. */
function isAscii(text: string): boolean {
  return /^[\x00-\x7F]*$/.test(text);
}

// ───────────────────────────────────────────────────────────────────────────
//  Grammar registry – a single source of truth for all supported languages
// ───────────────────────────────────────────────────────────────────────────

interface GrammarDefinition {
  /** Internal identifier, also used as the SupportedLanguage value */
  id: SupportedLanguage;
  /** WASM file name (must exist in dist/wasm/ and @cursorless/tree-sitter-wasms) */
  wasmFile: string;
  /** AST node types that represent structural scopes/nesting */
  scopeNodes: string[];
  /** Human-readable label for status bar display */
  label: string;
  /** VS Code language IDs that map to this grammar */
  vscodeLanguageIds: string[];
}

const GRAMMAR_REGISTRY: GrammarDefinition[] = [
  // ── Python ────────────────────────────────────────────────────────────
  {
    id: 'python',
    wasmFile: 'tree-sitter-python.wasm',
    label: 'Python',
    vscodeLanguageIds: ['python'],
    scopeNodes: [
      'module',
      'function_definition',
      'class_definition',
      'if_statement',
      'for_statement',
      'while_statement',
      'with_statement',
      'try_statement',
      'except_clause',
      'finally_clause',
      'else_clause',
      'elif_clause',
      'list_comprehension',
      'dictionary_comprehension',
      'set_comprehension',
      'generator_expression',
      'lambda',
    ],
  },

  // ── C-family (C, C++) ────────────────────────────────────────────────
  // Deliberately limited to languages the C grammar can actually parse.
  // C# and Objective-C were previously listed here and shipped with this
  // grammar, which silently produced garbage trees for their syntax — a
  // broken promise is worse than no support. Honest claims only.
  {
    id: 'c',
    wasmFile: 'tree-sitter-c.wasm',
    label: 'C',
    vscodeLanguageIds: ['c', 'cpp'],
    scopeNodes: [
      'translation_unit',
      'function_definition',
      'compound_statement',
      'if_statement',
      'for_statement',
      'while_statement',
      'do_statement',
      'switch_statement',
      'case_statement',
      'else_clause',
      'struct_specifier',
      'union_specifier',
      'enum_specifier',
    ],
  },

  // ── JavaScript ────────────────────────────────────────────────────────
  {
    id: 'javascript',
    wasmFile: 'tree-sitter-javascript.wasm',
    label: 'JavaScript',
    vscodeLanguageIds: ['javascript'],
    scopeNodes: [
      'program',
      'function_declaration',
      'function_expression',
      'arrow_function',
      'generator_function_declaration',
      'generator_function_expression',
      'class_declaration',
      'class_expression',
      'method_definition',
      'method_signature',
      'if_statement',
      'for_statement',
      'for_in_statement',
      'for_of_statement',
      'while_statement',
      'do_statement',
      'switch_statement',
      'try_statement',
      'catch_clause',
      'finally_clause',
      'else_clause',
      'block',
      'switch_case',
      'export_statement',
    ],
  },

  // ── TypeScript ────────────────────────────────────────────────────────
  {
    id: 'typescript',
    wasmFile: 'tree-sitter-typescript.wasm',
    label: 'TypeScript',
    vscodeLanguageIds: ['typescript'],
    scopeNodes: [
      'program',
      'function_declaration',
      'function_expression',
      'arrow_function',
      'generator_function_declaration',
      'class_declaration',
      'class_expression',
      'method_definition',
      'method_signature',
      'interface_declaration',
      'type_alias_declaration',
      'enum_declaration',
      'module',
      'namespace_definition',
      'if_statement',
      'for_statement',
      'for_in_statement',
      'for_of_statement',
      'while_statement',
      'do_statement',
      'switch_statement',
      'try_statement',
      'catch_clause',
      'finally_clause',
      'else_clause',
      'block',
      'switch_case',
      'export_statement',
      'abstract_class_declaration',
    ],
  },

  // ── TypeScript TSX (React/JSX) ────────────────────────────────────────
  {
    id: 'tsx',
    wasmFile: 'tree-sitter-tsx.wasm',
    label: 'TSX',
    vscodeLanguageIds: ['typescriptreact'],
    scopeNodes: [
      'program',
      'function_declaration',
      'function_expression',
      'arrow_function',
      'generator_function_declaration',
      'class_declaration',
      'class_expression',
      'method_definition',
      'method_signature',
      'interface_declaration',
      'type_alias_declaration',
      'enum_declaration',
      'module',
      'namespace_definition',
      'if_statement',
      'for_statement',
      'for_in_statement',
      'for_of_statement',
      'while_statement',
      'do_statement',
      'switch_statement',
      'try_statement',
      'catch_clause',
      'finally_clause',
      'else_clause',
      'block',
      'switch_case',
      'export_statement',
      'abstract_class_declaration',
      // JSX-specific scope nodes
      'jsx_element',
      'jsx_self_closing_element',
      'jsx_expression',
    ],
  },

  // ── Go ────────────────────────────────────────────────────────────────
  {
    id: 'go',
    wasmFile: 'tree-sitter-go.wasm',
    label: 'Go',
    vscodeLanguageIds: ['go'],
    scopeNodes: [
      'source_file',
      'function_declaration',
      'method_declaration',
      'if_statement',
      'for_statement',
      'expression_switch_statement',
      'type_switch_statement',
      'select_statement',
      'block',
      'case_clause',
      'communication_case',
      'func_literal',
    ],
  },

  // ── Rust ──────────────────────────────────────────────────────────────
  {
    id: 'rust',
    wasmFile: 'tree-sitter-rust.wasm',
    label: 'Rust',
    vscodeLanguageIds: ['rust'],
    scopeNodes: [
      'source_file',
      'function_item',
      'impl_item',
      'trait_item',
      'mod_item',
      'if_expression',
      'for_expression',
      'while_expression',
      'loop_expression',
      'match_expression',
      'match_arm',
      'block',
      'unsafe_block',
      'enum_item',
      'struct_item',
      'union_item',
      'macro_rules_definition',
    ],
  },

  // ── Ruby ──────────────────────────────────────────────────────────────
  {
    id: 'ruby',
    wasmFile: 'tree-sitter-ruby.wasm',
    label: 'Ruby',
    vscodeLanguageIds: ['ruby'],
    scopeNodes: [
      'program',
      'class',
      'module',
      'method',
      'singleton_method',
      'if',
      'unless',
      'for',
      'while',
      'until',
      'do_block',
      'block',
      'begin',
      'case',
      'when',
      'rescue',
      'ensure',
      'elsif',
      'else',
    ],
  },
];

// ── Build lookup map from the registry for O(1) access ──────────────────

/** VS Code language ID → GrammarDefinition */
const LANGUAGE_ID_TO_GRAMMAR = new Map<string, GrammarDefinition>();

for (const grammar of GRAMMAR_REGISTRY) {
  for (const langId of grammar.vscodeLanguageIds) {
    LANGUAGE_ID_TO_GRAMMAR.set(langId, grammar);
  }
}

/** Set of all supported VS Code language IDs (for quick checks) */
export const SUPPORTED_LANGUAGE_IDS = new Set(LANGUAGE_ID_TO_GRAMMAR.keys());

/**
 * Map a VS Code language ID to a grammar definition.
 * Returns null if the language is not supported.
 */
function grammarForLanguageId(languageId: string): GrammarDefinition | null {
  return LANGUAGE_ID_TO_GRAMMAR.get(languageId) ?? null;
}

/**
 * Normalize the document text by removing Windows-style line endings
 * so that position calculations align correctly.
 */
function normalizeText(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

// ───────────────────────────────────────────────────────────────────────────
//  Construct classification – turns AST node types into spoken descriptions
// ───────────────────────────────────────────────────────────────────────────

/**
 * How a construct is described aloud and which audio "family" it belongs to.
 * The family selects the tone timbre in the webview audio engine.
 */
interface ConstructClass {
  /** Human label used in speech: 'function', 'class', 'for loop', ... */
  label: string;
  /** Timbre family used by the audio engine */
  family: 'function' | 'class' | 'loop' | 'conditional' | 'block' | 'other';
}

/**
 * Node type → spoken construct mapping, covering every supported grammar.
 * Node types not listed here fall back to their raw snake_case name.
 */
const CONSTRUCT_CLASSES: Record<string, ConstructClass> = {
  // ── Python ──
  module: { label: 'module', family: 'other' },
  function_definition: { label: 'function', family: 'function' },
  class_definition: { label: 'class', family: 'class' },
  if_statement: { label: 'if statement', family: 'conditional' },
  for_statement: { label: 'for loop', family: 'loop' },
  while_statement: { label: 'while loop', family: 'loop' },
  with_statement: { label: 'with block', family: 'block' },
  try_statement: { label: 'try block', family: 'block' },
  except_clause: { label: 'except clause', family: 'block' },
  finally_clause: { label: 'finally clause', family: 'block' },
  else_clause: { label: 'else clause', family: 'block' },
  elif_clause: { label: 'elif clause', family: 'conditional' },
  lambda: { label: 'lambda function', family: 'function' },

  // ── C-family ──
  translation_unit: { label: 'file', family: 'other' },
  // (function_definition already defined above in the Python section)
  compound_statement: { label: 'block', family: 'block' },
  do_statement: { label: 'do-while loop', family: 'loop' },
  switch_statement: { label: 'switch statement', family: 'block' },
  case_statement: { label: 'case clause', family: 'block' },
  struct_specifier: { label: 'struct', family: 'class' },
  union_specifier: { label: 'union', family: 'class' },
  enum_specifier: { label: 'enum', family: 'class' },

  // ── JavaScript / TypeScript ──
  program: { label: 'file', family: 'other' },
  function_declaration: { label: 'function', family: 'function' },
  function_expression: { label: 'function', family: 'function' },
  arrow_function: { label: 'arrow function', family: 'function' },
  generator_function_declaration: { label: 'generator function', family: 'function' },
  generator_function_expression: { label: 'generator function', family: 'function' },
  class_declaration: { label: 'class', family: 'class' },
  class_expression: { label: 'class', family: 'class' },
  abstract_class_declaration: { label: 'abstract class', family: 'class' },
  method_definition: { label: 'method', family: 'function' },
  method_signature: { label: 'method', family: 'function' },
  interface_declaration: { label: 'interface', family: 'class' },
  enum_declaration: { label: 'enum', family: 'class' },
  namespace_definition: { label: 'namespace', family: 'block' },
  for_in_statement: { label: 'for-in loop', family: 'loop' },
  for_of_statement: { label: 'for-of loop', family: 'loop' },
  catch_clause: { label: 'catch clause', family: 'block' },
  switch_case: { label: 'case clause', family: 'block' },
  export_statement: { label: 'export', family: 'other' },
  jsx_element: { label: 'JSX element', family: 'block' },
  jsx_self_closing_element: { label: 'JSX element', family: 'block' },
  // try_statement / finally_clause / else_clause are shared with the
  // Python section above (flat Record, one entry per node type), so
  // JavaScript try/catch/finally announce through those global entries.

  // ── Go ──
  source_file: { label: 'file', family: 'other' },
  // (function_declaration already defined above in the JavaScript section)
  method_declaration: { label: 'method', family: 'function' },
  func_literal: { label: 'anonymous function', family: 'function' },
  expression_switch_statement: { label: 'switch statement', family: 'block' },
  type_switch_statement: { label: 'type switch', family: 'block' },
  select_statement: { label: 'select statement', family: 'block' },
  expression_case: { label: 'case clause', family: 'block' },
  default_case: { label: 'default clause', family: 'block' },
  communication_case: { label: 'case clause', family: 'block' },

  // ── Rust ──
  function_item: { label: 'function', family: 'function' },
  impl_item: { label: 'implementation block', family: 'class' },
  trait_item: { label: 'trait', family: 'class' },
  mod_item: { label: 'module', family: 'block' },
  if_expression: { label: 'if expression', family: 'conditional' },
  if_let_expression: { label: 'if-let expression', family: 'conditional' },
  for_expression: { label: 'for loop', family: 'loop' },
  while_expression: { label: 'while loop', family: 'loop' },
  while_let_expression: { label: 'while-let loop', family: 'loop' },
  loop_expression: { label: 'infinite loop', family: 'loop' },
  match_expression: { label: 'match expression', family: 'block' },
  match_arm: { label: 'match arm', family: 'block' },
  unsafe_block: { label: 'unsafe block', family: 'block' },
  enum_item: { label: 'enum', family: 'class' },
  struct_item: { label: 'struct', family: 'class' },
  union_item: { label: 'union', family: 'class' },
  macro_rules_definition: { label: 'macro', family: 'other' },

  // ── Ruby ──
  // NOTE: Ruby 'module' nodes share the 'module' key with Python's file
  // root, which MUST stay family 'other' (or every top-level cursor move
  // would announce "This is the module"). Ruby modules are therefore not
  // construct-announced — depth counting still works via scopeNodes.
  class: { label: 'class', family: 'class' },
  method: { label: 'method', family: 'function' },
  singleton_method: { label: 'singleton method', family: 'function' },
  if: { label: 'if statement', family: 'conditional' },
  unless: { label: 'unless statement', family: 'conditional' },
  for: { label: 'for loop', family: 'loop' },
  while: { label: 'while loop', family: 'loop' },
  until: { label: 'until loop', family: 'loop' },
  case: { label: 'case statement', family: 'block' },
  do_block: { label: 'do block', family: 'block' },
  begin: { label: 'begin block', family: 'block' },
  when: { label: 'when clause', family: 'block' },
  rescue: { label: 'rescue clause', family: 'block' },
  ensure: { label: 'ensure clause', family: 'block' },
  elsif: { label: 'elsif clause', family: 'conditional' },
  else: { label: 'else clause', family: 'block' },
};

// ───────────────────────────────────────────────────────────────────────────
//  Plain-language paraphrase tables — turn code tokens into spoken words
//  so narration reads like a human explanation, not raw symbols.
// ───────────────────────────────────────────────────────────────────────────

/** Ordered list of code tokens → spoken words (longest match first). */
const OPERATOR_WORDS: Array<[RegExp, string]> = [
  [/\btrue\b/g, 'true'],
  [/\bfalse\b/g, 'false'],
  [/\bnull\b/g, 'null'],
  [/\bundefined\b/g, 'undefined'],
  // Inequality must be matched BEFORE equality: /!==?/ covers '!==' and
  // '!=', and if /===?/ ran first it would swallow the '==' inside '!=='.
  [/!==?/g, 'does not equal'],
  [/===?/g, 'equals'],
  [/>=/g, 'at least'],
  [/<=/g, 'at most'],
  [/&&/g, 'and'],
  [/\|\|/g, 'or'],
  [/=>/g, 'maps to'],
  // Nullish coalescing reads as "or" (a ?? b → "a or b"); optional
  // chaining is silent (user?.name → "user name", not "user if name").
  // Both must precede the lone '?' rule (ternary → "if").
  [/\?\?/g, 'or'],
  [/\?\./g, ''],
  [/\+\+/g, 'increment'],
  [/--/g, 'decrement'],
  [/->/g, 'to'],
  [/\+\=/g, 'plus equals'],
  [/-\=/g, 'minus equals'],
  [/\+\s*/g, 'plus'],
  [/-\s*/g, 'minus'],
  [/\*\s*/g, 'times'],
  [/\/\s*/g, 'divided by'],
  [/\%/g, 'percent'],
  [/\?/g, 'if'],
  // Spread syntax is silent ({ ...a } → "a", ...rest → "rest"); must
  // precede the two-dot range rule so a real range keeps "dot dot".
  [/\.\.\./g, ''],
  [/\.\./g, 'dot dot'],
  [/=/g, 'equals'],
  [/>/g, 'greater than'],
  [/</g, 'less than'],
  [/!/g, 'not'],
];

/**
 * Common call-name prefixes → plain-English "what it does" hints.
 * Used only to phrase calls naturally (e.g. fetchX → "fetches data").
 */
const CALL_VERBS: Record<string, string> = {
  // Infinitive forms: used as "Calls X to <verb phrase>" ("to fetch data").
  fetch: 'fetch data',
  get: 'get data',
  load: 'load data',
  send: 'send data',
  post: 'post data',
  save: 'save data',
  update: 'update data',
  set: 'set a value',
  create: 'create something',
  build: 'build something',
  parse: 'parse data',
  convert: 'convert data',
  render: 'render the view',
  display: 'display something',
  show: 'show something',
  validate: 'validate input',
  check: 'check something',
  handle: 'handle an event',
  process: 'process data',
  delete: 'delete data',
  remove: 'remove something',
  find: 'search for something',
  filter: 'filter data',
  map: 'transform data',
  sort: 'sort data',
  log: 'log a message',
  print: 'print a message',
  read: 'read data',
  write: 'write data',
  open: 'open something',
  close: 'close something',
  start: 'start something',
  stop: 'stop something',
  init: 'initialize something',
  calculate: 'calculate a value',
  compute: 'compute a value',
  format: 'format data',
  transform: 'transform data',
  upload: 'upload data',
  download: 'download data',
  register: 'register something',
  login: 'log the user in',
  logout: 'log the user out',
  notify: 'send a notification',
  emit: 'emit an event',
  trigger: 'trigger an event',
  retry: 'retry the operation',
  cancel: 'cancel the operation',
  wait: 'wait',
  sleep: 'sleep',
};

/**
 * Find the human-readable name of a construct node (e.g. 'fetchData').
 * Tries the grammar's 'name' field first, then looks for identifier-ish
 * children (covers C's declarator → identifier shape).
 */
function findConstructName(node: SyntaxNode): string {
  const nameField = node.childForFieldName('name');
  if (nameField) {
    const text = nameField.text.trim();
    // Computed/pattern names (ESLint's [["Identifier","PrivateIdentifier"]],
    // destructuring targets) would leak brackets or quotes into narration —
    // fall through so callers speak the construct without a name. Ruby
    // predicate/bang methods (valid?, save!) drop their trailing '?'/'!',
    // which would otherwise garble through TTS.
    if (text && !/[[\]"'`]/.test(text)) {
      return text.replace(/[?!]$/g, '');
    }
  }

  // JS/TS: `const fetchData = () => ...` — the name lives on the enclosing
  // variable declarator, not on the arrow function node itself. Without
  // this, every arrow function would be announced as "unnamed".
  if (/arrow_function|function_expression/.test(node.type) && node.parent) {
    const declarator = node.parent;
    if (/declarator/.test(declarator.type)) {
      const parentName = declarator.childForFieldName('name');
      if (parentName && parentName.text.trim()) return parentName.text.trim();
    }
  }

  // C-family: function_definition → declarator → function_declarator →
  // identifier. Search the declarator subtree for the first identifier.
  const declarator = node.childForFieldName('declarator');
  if (declarator) {
    const found = findIdentifierIn(declarator);
    if (found) return found;
  }

  for (const child of node.namedChildren) {
    if (
      /identifier|property_identifier|method_name|symbol/.test(child.type) &&
      child.text.trim()
    ) {
      return child.text.trim();
    }
  }
  return '';
}

/** Recursively find the first identifier-like node's text in a subtree. */
function findIdentifierIn(node: SyntaxNode): string {
  if (
    /identifier|property_identifier|method_name|symbol/.test(node.type) &&
    node.text.trim()
  ) {
    return node.text.trim();
  }
  for (const child of node.namedChildren) {
    const found = findIdentifierIn(child);
    if (found) return found;
  }
  return '';
}

/**
 * Walk up from a node to the nearest *named* construct (function, class,
 * loop, conditional, block). Returns null if only the root is found.
 */
function nearestConstruct(node: SyntaxNode): SyntaxNode | null {
  let current: SyntaxNode | null = node;
  while (current) {
    const cls = CONSTRUCT_CLASSES[current.type];
    if (cls && cls.family !== 'other') {
      return current;
    }
    current = current.parent;
  }
  return null;
}

/**
 * Walk up from a node to the nearest *statement* the cursor sits on: a
 * declaration, assignment, call, return, import, comment, or a construct
 * like an if/for/switch. Used so clicking anywhere inside a statement
 * narrates the whole statement ("Declares data, set to the result of
 * calling fetchData"), not just the tiny token under the cursor.
 */
function nearestStatementNode(node: SyntaxNode): SyntaxNode {
  let current: SyntaxNode | null = node;
  while (current) {
    if (
      /(statement|declaration|assignment|return|import|export|comment)$/.test(
        current.type
      )
    ) {
      return current;
    }
    const cls = CONSTRUCT_CLASSES[current.type];
    if (cls && cls.family !== 'other') {
      return current;
    }
    current = current.parent;
  }
  return node;
}

/**
 * Build the full ancestor chain of constructs from the cursor to the root,
 * outermost first. Used by the GPS narration logic to detect entering and
 * leaving constructs as the cursor moves.
 *
 * @param describe - optional callback that turns a construct node into a rich
 *                   human noun phrase (e.g. "the function fetchData, which
 *                   takes 2 parameters: url, options").
 */
function constructStackFor(
  node: SyntaxNode,
  describe?: (node: SyntaxNode, cls: ConstructClass, name: string) => string
): ConstructInfo[] {
  const reversed: SyntaxNode[] = [];
  let current: SyntaxNode | null = node;
  while (current) {
    const cls = CONSTRUCT_CLASSES[current.type];
    if (cls && cls.family !== 'other') {
      reversed.push(current);
    }
    current = current.parent;
  }
  reversed.reverse(); // outermost first
  const stack: ConstructInfo[] = [];
  for (const c of reversed) {
    const cls = CONSTRUCT_CLASSES[c.type];
    if (cls) {
      const name = findConstructName(c);
      stack.push({
        label: cls.label,
        name,
        family: cls.family,
        line: c.startPosition.row + 1,
        detail: describe
          ? describe(c, cls, name)
          : `${cls.label}${name ? ` ${name}` : ''}`,
      });
    }
  }
  return stack;
}

// ───────────────────────────────────────────────────────────────────────────
//  AstParser class
// ───────────────────────────────────────────────────────────────────────────

/**
 * Manages tree-sitter initialization, parsing, and scope depth calculation.
 * Maintains a lazy-loaded Map of parsers indexed by grammar ID.
 *
 * web-tree-sitter exports a TreeSitter namespace; we use TreeSitter.Parser
 * for the Parser class and TreeSitter.Language for grammar loading.
 */
/**
 * Optional logger so the extension host can surface parser diagnostics
 * in a visible Output channel (not just the hidden devtools console).
 */
export interface AstParserLogger {
  log(message: string): void;
  error(message: string): void;
}

export class AstParser {
  /** Cached parser instances: grammar ID → Parser */
  private parsers = new Map<SupportedLanguage, TreeSitter.Parser>();
  private treeSitterInitialized = false;
  /** In-flight core-init promise — single-flight guard against double init. */
  private initPromise: Promise<void> | undefined;
  /** Document-version-keyed tree cache (bounded, see setDocCache). */
  private docCache = new Map<string, DocTreeEntry>();
  /**
   * Memoized rich construct descriptions, keyed by
   * `${uri}|${version}|${node type}|${start row}:${start col}`.
   * describeConstructDetail walks a construct's whole body (summarizeBody
   * counts its calls, loops and conditionals) — the dominant cost of a
   * cursor move. Without this, every move inside a large function re-walks
   * that function; with it, only the first move per document version pays
   * the price. Version-keyed, so any edit invalidates entries naturally.
   */
  private describeMemo = new Map<string, string>();
  private readonly describeMemoMax = 512;
  /** Total tree parses performed (cache misses) — for tests/diagnostics. */
  private parses = 0;
  private wasmPath: string;
  private readonly logger: AstParserLogger | undefined;

  /**
   * @param extensionPath - The absolute path to the extension directory
   *                        (provided by ExtensionContext.extensionPath)
   * @param logger        - Optional diagnostic logger (e.g. VS Code Output channel)
   */
  constructor(extensionPath: string, logger?: AstParserLogger) {
    this.wasmPath = vscode.Uri.joinPath(
      vscode.Uri.file(extensionPath),
      'dist',
      'wasm'
    ).fsPath;
    this.logger = logger;
  }

  /** Route a log message through the optional logger (or console if none). */
  private log(message: string): void {
    if (this.logger) {
      this.logger.log(message);
    } else {
      console.log(`[SpatialCode] ${message}`);
    }
  }

  /** Route an error message through the optional logger (or console if none). */
  private logError(message: string): void {
    if (this.logger) {
      this.logger.error(message);
    } else {
      console.error(`[SpatialCode] ${message}`);
    }
  }

  /**
   * Initialize web-tree-sitter core WASM runtime.
   * Called automatically when the first grammar is loaded.
   */
  async initialize(): Promise<void> {
    if (this.treeSitterInitialized) return;
    // Single-flight guard: concurrent first-loads (e.g. a cursor move while
    // another command loads a grammar) share ONE init instead of running
    // TreeSitter.Parser.init() twice.
    if (!this.initPromise) {
      this.initPromise = this.doInitialize();
    }
    try {
      await this.initPromise;
    } catch (error) {
      this.initPromise = undefined; // allow a clean retry on the next call
      throw error;
    }
  }

  private async doInitialize(): Promise<void> {
    try {
      // web-tree-sitter (v0.26+) is an ESM package. When esbuild bundles it
      // into the CJS extension host, its internal import.meta.url-based path
      // resolution breaks and the loader passes `undefined` to fs.readFileSync
      // ("The argument 'filename' must be ... Received undefined").
      //
      // Fix: read the core WASM binary ourselves and hand it over via the
      // `wasmBinary` module option. Emscripten short-circuits all file-based
      // loading when this is provided, so no path resolution happens at all.
      const coreWasmPath = path.join(this.wasmPath, 'tree-sitter.wasm');
      const wasmBinary = fs.readFileSync(coreWasmPath);

      await TreeSitter.Parser.init({
        wasmBinary,
        locateFile: (scriptName: string) => {
          return `${this.wasmPath}/${scriptName}`;
        },
      });

      this.treeSitterInitialized = true;
      this.log('Tree-sitter WASM core initialized');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logError(`Tree-sitter init failed: ${message}`);
      throw new Error(`Tree-sitter initialization failed: ${message}`);
    }
  }

  /**
   * Lazily load and cache a grammar's WASM parser.
   */
  private async loadGrammar(grammar: GrammarDefinition): Promise<TreeSitter.Parser> {
    const cached = this.parsers.get(grammar.id);
    if (cached) return cached;

    if (!this.treeSitterInitialized) {
      await this.initialize();
    }

    try {
      // Read the grammar WASM bytes ourselves and pass them as a Uint8Array.
      // Language.load's string-path branch internally does
      // `await import("fs/promises")` — a dynamic import of a Node builtin
      // that is unreliable inside the bundled extension host and fails with
      // a silent, empty error. Passing the bytes (Buffer is a Uint8Array
      // subclass) takes the `input instanceof Uint8Array` branch, which
      // performs no dynamic import and no path resolution at all — the same
      // strategy that already fixed the core WASM init.
      const wasmPath = path.join(this.wasmPath, grammar.wasmFile);
      const wasmBinary = fs.readFileSync(wasmPath);
      const language = await TreeSitter.Language.load(wasmBinary);
      const parser = new TreeSitter.Parser();
      parser.setLanguage(language);
      this.parsers.set(grammar.id, parser);
      this.log(`Loaded grammar: ${grammar.label} (${grammar.wasmFile})`);
      return parser;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logError(`Failed to load ${grammar.label} grammar: ${message}`);
      throw new Error(`${grammar.label} grammar load failed: ${message}`);
    }
  }

  /**
   * Get (or build) the parse tree for a document, reusing the previous
   * tree when the version is unchanged and applying incremental edits when
   * it changed by exactly one edit. Falls back to a full parse whenever the
   * incremental path isn't provably safe (mixed line endings, non-ASCII
   * text, or multiple edits), so correctness is never compromised.
   */
  /**
   * Get (or build) the parse tree for a document.
   *
   * @param preNormalizedText - Optional pre-normalized text. describeAtCursor
   *   normalizes once for its own line/column math and passes it here so the
   *   hot path doesn't run the normalize regex over the whole file twice.
   */
  private async treeFor(
    text: string,
    grammar: GrammarDefinition,
    ctx?: ParseContext,
    preNormalizedText?: string
  ): Promise<TreeSitter.Tree | null> {
    const parser = await this.loadGrammar(grammar);
    const normalizedText = preNormalizedText ?? normalizeText(text);

    if (ctx) {
      const cached = this.docCache.get(ctx.uri);
      if (cached && cached.grammarId === grammar.id) {
        // Nothing changed since the last parse — reuse the tree (zero cost
        // for pure cursor navigation, the most common case). Deliberately
        // NO purity scans happen before this early return: the unchanged
        // path is the hottest one and must stay zero-scan.
        if (cached.version === ctx.version) {
          return cached.tree;
        }
        // Exactly one edit since the previous version AND both texts are
        // LF-only and pure ASCII (so UTF-16 offsets == byte offsets) —
        // only then is the incremental path guaranteed correct. Purity of
        // the OLD text is read from cached flags, not re-scanned; the NEW
        // text is scanned exactly ONCE, here — never on the unchanged path.
        const ascii = isAscii(normalizedText);
        const lfOnly = !normalizedText.includes('\r');
        if (
          cached.version === ctx.version - 1 &&
          ctx.edits &&
          ctx.edits.length === 1 &&
          cached.ascii &&
          cached.lfOnly &&
          ascii &&
          lfOnly
        ) {
          try {
            // web-tree-sitter's incremental API edits the PREVIOUS TREE
            // (Tree#edit), not the parser: apply the edit descriptor to the
            // cached tree so its ranges match the new text, then hand it
            // back to parse() as the old tree — only the changed region is
            // re-parsed instead of the whole file.
            cached.tree.edit(new TreeSitter.Edit(ctx.edits[0]));
            const tree = parser.parse(normalizedText, cached.tree);
            if (tree) {
              this.parses++;
              this.setDocCache(ctx.uri, grammar.id, ctx.version, tree, normalizedText, ascii, lfOnly);
              return tree;
            }
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error);
            this.logError(`Incremental re-parse failed (${message}); falling back to a full parse`);
          }
        }
      }
    }

    const tree = parser.parse(normalizedText);
    if (tree) {
      this.parses++;
      if (ctx) {
        // Full-parse cache path: compute purity flags once for the entry.
        const ascii = isAscii(normalizedText);
        const lfOnly = !normalizedText.includes('\r');
        this.setDocCache(ctx.uri, grammar.id, ctx.version, tree, normalizedText, ascii, lfOnly);
      }
    }
    return tree;
  }

  /** Store a document's tree, evicting the oldest entry past a bound. */
  private setDocCache(
    uri: string,
    grammarId: SupportedLanguage,
    version: number,
    tree: TreeSitter.Tree,
    text: string,
    ascii: boolean,
    lfOnly: boolean
  ): void {
    // Bound the cache so long sessions with many files can't grow unbounded.
    if (this.docCache.size >= 64 && !this.docCache.has(uri)) {
      const oldest = this.docCache.keys().next().value;
      if (oldest !== undefined) this.docCache.delete(oldest);
    }
    // NOTE: it is safe for a stale in-flight parse to overwrite a NEWER
    // entry here. Each entry's version label and text always come from the
    // SAME call, and the incremental path additionally requires an exact
    // one-version gap (cached.version === ctx.version - 1), so an outdated
    // tree can never be combined with the wrong edit descriptor. At worst
    // an older write causes one extra full re-parse — never wrong output.
    this.docCache.set(uri, { grammarId, version, tree, text, ascii, lfOnly });
  }

  /**
   * Describe the code structure at the cursor position.
   *
   * Returns the spoken description of the nearest construct (e.g. "function
   * fetchData, 3 parameters"), the construct family (for timbre selection),
   * the current line text, and the full ancestor construct stack (for GPS
   * enter/leave narration). All generated locally from the AST — no
   * external services.
   */
  async describeAtCursor(
    text: string,
    line: number,
    column: number,
    languageId: string,
    ctx?: ParseContext
  ): Promise<{
    scopeDepth: number;
    nodeType: string;
    constructLabel: string;
    constructName: string;
    constructFamily: string;
    speechText: string;
    lineText: string;
    /**
     * Description of the statement under the cursor ('' on blank lines),
     * used so every click narrates what's there, not just construct bounds.
     */
    lineSpeech: string;
    /** Stable identity of the statement under the cursor (change detection). */
    nodeId: string;
    /** Full ancestor construct chain, outermost first (for GPS narration) */
    constructStack: ConstructInfo[];
    language: SupportedLanguage | 'unknown';
    success: boolean;
    errorMessage?: string;
  }> {
    const grammar = grammarForLanguageId(languageId);

    if (!grammar) {
      return {
        scopeDepth: 0,
        nodeType: 'unsupported',
        constructLabel: '',
        constructName: '',
        constructFamily: 'other',
        speechText: `Unsupported language: ${languageId}`,
        lineText: '',
        lineSpeech: '',
        nodeId: '',
        constructStack: [],
        language: 'unknown',
        success: false,
        errorMessage: `Unsupported language: ${languageId}`,
      };
    }

    try {
      // Normalize ONCE here and hand the result to treeFor so the hot path
      // doesn't run the \r\n regex over the whole file twice per cursor move.
      const normalizedText = normalizeText(text);
      const tree = await this.treeFor(text, grammar, ctx, normalizedText);

      if (!tree) {
        return this.failedDescribe('parse-failed', grammar.id, 'Tree-sitter parse returned null');
      }

      const rootNode = rootNodeOf(tree);
      // VS Code reports columns in UTF-16 code units; tree-sitter expects
      // byte columns. Convert so non-ASCII code still resolves correctly.
      const rawLines = normalizedText.split('\n');
      const byteColumn = Buffer.byteLength(
        (rawLines[line] ?? '').slice(0, column),
        'utf8'
      );
      const nodeAtCursor = rootNode.namedDescendantForPosition({
        row: line,
        column: byteColumn,
      });

      if (!nodeAtCursor) {
        return this.failedDescribe('none', grammar.id, 'No node found at cursor');
      }

      // ── Scope depth (count scope-bearing ancestors) ────────────────
      const scopeSet = new Set(grammar.scopeNodes);
      let scopeDepth = 0;
      let current: SyntaxNode | null = nodeAtCursor;
      while (current) {
        if (scopeSet.has(current.type)) {
          scopeDepth++;
        }
        current = current.parent;
      }
      const adjustedDepth = Math.max(0, scopeDepth - 1);

      // ── Nearest named construct ────────────────────────────────────
      const construct = nearestConstruct(nodeAtCursor);
      const cls = construct
        ? CONSTRUCT_CLASSES[construct.type]
        : undefined;
      const constructLabel = cls?.label ?? nodeAtCursor.type.replace(/_/g, ' ');
      const constructName = construct ? findConstructName(construct) : '';
      const constructFamily = cls?.family ?? 'other';

      // ── Spoken description (rule-based, plain language) ────────────
      // No raw node types or "depth N" jargon — natural phrasing that a
      // screen reader reads comfortably. Depth is conveyed by the tone.
      let speechText: string;
      if (construct && cls) {
        speechText = this.describeBlock(construct, cls, constructName);
      } else {
        speechText =
          this.paraphraseNode(nodeAtCursor) ??
          nodeAtCursor.type.replace(/_/g, ' ');
      }

      // ── Current line text (for line narration) ─────────────────────
      const lineText = rawLines[line]?.trim() ?? '';

      // ── Statement under the cursor (for everywhere-narration) ──────
      // Clicking anywhere inside a statement describes the whole statement
      // ("Declares data, set to the result of calling fetchData"), so every
      // cursor move can narrate — not just construct enter/leave events.
      const stmtNode = nearestStatementNode(nodeAtCursor);
      const stmtCls = CONSTRUCT_CLASSES[stmtNode.type];
      const stmtIsConstruct = !!stmtCls && stmtCls.family !== 'other';
      const lineSpeech = lineText
        ? stmtIsConstruct
          ? this.describeBlock(stmtNode, stmtCls!, findConstructName(stmtNode))
          : (this.paraphraseNode(stmtNode) ??
             this.shortWords(stmtNode.text) ??
             stmtNode.type.replace(/_/g, ' '))
        : '';
      const nodeId = `${stmtNode.type}:${stmtNode.startPosition.row}:${stmtNode.startPosition.column}`;

      return {
        scopeDepth: adjustedDepth,
        nodeType: nodeAtCursor.type,
        constructLabel,
        constructName,
        constructFamily,
        speechText,
        lineText,
        lineSpeech,
        nodeId,
        constructStack: constructStackFor(nodeAtCursor, (n, c, nm) =>
          this.memoConstructDetail(ctx, n, c, nm)
        ),
        language: grammar.id,
        success: true,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logError(`Describe error: ${message}`);
      return this.failedDescribe('error', grammar.id, message);
    }
  }

  /** Build a failed describeAtCursor result. */
  private failedDescribe(
    nodeType: string,
    language: SupportedLanguage,
    errorMessage: string
  ): {
    scopeDepth: number;
    nodeType: string;
    constructLabel: string;
    constructName: string;
    constructFamily: string;
    speechText: string;
    lineText: string;
    lineSpeech: string;
    nodeId: string;
    constructStack: ConstructInfo[];
    language: SupportedLanguage | 'unknown';
    success: boolean;
    errorMessage?: string;
  } {
    return {
      scopeDepth: 0,
      nodeType,
      constructLabel: '',
      constructName: '',
      constructFamily: 'other',
      speechText: errorMessage,
      lineText: '',
      lineSpeech: '',
      nodeId: '',
      constructStack: [],
      language,
      success: false,
      errorMessage,
    };
  }

  /**
   * Build a spoken "file outline": every top-level function/class/method
   * with its name and line number, plus a summary sentence. Used by the
   * "hear file structure" command to give a quick audio map of the file.
   */
  async getOutline(
    text: string,
    languageId: string,
    ctx?: ParseContext
  ): Promise<{
    entries: OutlineEntry[];
    speechText: string;
    language: SupportedLanguage | 'unknown';
    success: boolean;
    errorMessage?: string;
  }> {
    const grammar = grammarForLanguageId(languageId);

    if (!grammar) {
      return {
        entries: [],
        speechText: `Unsupported language: ${languageId}`,
        language: 'unknown',
        success: false,
        errorMessage: `Unsupported language: ${languageId}`,
      };
    }

    try {
      const tree = await this.treeFor(text, grammar, ctx);

      if (!tree) {
        return {
          entries: [],
          speechText: 'Could not parse the file.',
          language: grammar.id,
          success: false,
          errorMessage: 'Tree-sitter parse returned null',
        };
      }

      const rootNode = rootNodeOf(tree);
      const entries: OutlineEntry[] = [];
      const scopeSet = new Set(grammar.scopeNodes);

      // Walk the whole tree, collecting definition-ish constructs.
      const walk = (node: SyntaxNode, ancestors: SyntaxNode[]): void => {
        const cls = CONSTRUCT_CLASSES[node.type];
        if (
          cls &&
          (cls.family === 'function' || cls.family === 'class') &&
          node.type !== 'function_expression' &&
          node.type !== 'arrow_function' &&
          node.type !== 'func_literal'
        ) {
          let depth = 0;
          for (const anc of ancestors) {
            if (scopeSet.has(anc.type)) depth++;
          }
          entries.push({
            label: cls.label,
            name: findConstructName(node),
            line: node.startPosition.row + 1,
            depth: Math.max(0, depth - 1),
            family: cls.family,
            detail: this.outlineDetail(node, cls),
          });
        }
        for (const child of node.namedChildren) {
          walk(child, [...ancestors, node]);
        }
      };
      walk(rootNode, []);

      // Sort by line number for a top-to-bottom reading order.
      entries.sort((a, b) => a.line - b.line);

      // Cap the spoken list to avoid overwhelming the listener.
      const spoken = entries.slice(0, 20);
      let speechText: string;
      if (entries.length === 0) {
        speechText = `No functions or classes found in this ${grammar.label} file.`;
      } else {
        const countLine = `${entries.length} definition${entries.length === 1 ? '' : 's'} in this file.`;
        const list = spoken
          .map((e) => `${e.label} ${e.name || 'unnamed'} on line ${e.line}${e.detail ? `, ${e.detail}` : ''}`)
          .join('. ');
        const overflow = entries.length > spoken.length
          ? ` Plus ${entries.length - spoken.length} more.`
          : '';
        speechText = `${countLine} ${list}.${overflow}`;
      }

      return {
        entries,
        speechText,
        language: grammar.id,
        success: true,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logError(`Outline error: ${message}`);
      return {
        entries: [],
        speechText: `Could not outline the file: ${message}`,
        language: grammar.id,
        success: false,
        errorMessage: message,
      };
    }
  }

  /**
   * Build a structure-aware "read script": an ordered list of spoken
   * segments that narrate the code with nesting pauses and block
   * boundaries ("begin if statement", "end if statement"). This is the
   * flagship feature — reading code the way a well-narrated audio book
   * reads prose, instead of dumping characters and symbols.
   *
   * Optionally restrict to a line range (used to read a single function).
   */
  async buildReadScript(
    text: string,
    languageId: string,
    startLine?: number,
    endLine?: number,
    ctx?: ParseContext
  ): Promise<{
    segments: ReadSegment[];
    speechText: string;
    language: SupportedLanguage | 'unknown';
    success: boolean;
    errorMessage?: string;
  }> {
    const grammar = grammarForLanguageId(languageId);

    if (!grammar) {
      return {
        segments: [],
        speechText: `Unsupported language: ${languageId}`,
        language: 'unknown',
        success: false,
        errorMessage: `Unsupported language: ${languageId}`,
      };
    }

    try {
      const tree = await this.treeFor(text, grammar, ctx);

      if (!tree) {
        return {
          segments: [],
          speechText: 'Could not parse the file.',
          language: grammar.id,
          success: false,
          errorMessage: 'Tree-sitter parse returned null',
        };
      }

      const rootNode = rootNodeOf(tree);
      const scopeSet = new Set(grammar.scopeNodes);
      const segments: ReadSegment[] = [];
      const MAX_SEGMENTS = 250;

      // Recursive AST walk → spoken segments.
      // isRoot defaults to false for recursive calls (only the initial call
      // passes true so the file root isn't announced as a construct).
      const visit = (node: SyntaxNode, depth: number, isRoot = false): void => {
        if (segments.length >= MAX_SEGMENTS) return;

        // Respect the optional line range
        if (endLine !== undefined && node.startPosition.row > endLine) return;
        if (startLine !== undefined && node.endPosition.row < startLine) return;

        const cls = CONSTRUCT_CLASSES[node.type];
        const isScope = scopeSet.has(node.type);

        // Scope boundary: announce a plain-language description of the block
        // ("Function fetchData, takes 2 parameters"), then its contents, then
        // "End of ...". Every classified construct gets a boundary EXCEPT C's
        // plain brace container compound_statement — it appears around every
        // brace pair, so announcing it would be noise. JS's statement_block and
        // Go/Rust's block have no class entry, so they stay silent containers.
        if (
          isScope &&
          cls &&
          cls.family !== 'other' &&
          node.type !== 'compound_statement' &&
          !isRoot
        ) {
          const name = findConstructName(node);
          const phrase = this.describeBlock(node, cls, name);
          segments.push({ text: phrase, depth, boundary: 'enter' });
          for (const child of node.namedChildren) {
            visit(child, depth + 1);
          }
          // Exit announces the same rich description, so a listener who
          // missed the entry (or needs a recap) still hears what was read.
          segments.push({
            text: `That's the end of ${this.describeConstructDetail(node, cls, name)}.`,
            depth,
            boundary: 'exit',
          });
          return;
        }

        // Leaf statement / comment → read its plain-language paraphrase
        const leafPhrase = this.paraphraseNode(node);
        if (leafPhrase) {
          segments.push({ text: leafPhrase, depth, boundary: 'statement' });
          return;
        }

        // Container node → descend without changing depth
        for (const child of node.namedChildren) {
          visit(child, depth);
        }
      };
      visit(rootNode, 0, true);

      const summary =
        segments.length === 0
          ? `No readable content in this ${grammar.label} file.`
          : `${segments.length} block${segments.length === 1 ? '' : 's'} in this file.`;
      return {
        segments,
        speechText: summary,
        language: grammar.id,
        success: true,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logError(`Read script error: ${message}`);
      return {
        segments: [],
        speechText: `Could not read the code: ${message}`,
        language: grammar.id,
        success: false,
        errorMessage: message,
      };
    }
  }

  /**
   * Build a read script for the nearest function/class containing the
   * cursor — the "read this function aloud" command.
   */
  async readFunctionAt(
    text: string,
    line: number,
    column: number,
    languageId: string,
    ctx?: ParseContext
  ): Promise<{
    segments: ReadSegment[];
    speechText: string;
    language: SupportedLanguage | 'unknown';
    success: boolean;
    errorMessage?: string;
  }> {
    const grammar = grammarForLanguageId(languageId);
    if (!grammar) {
      return {
        segments: [],
        speechText: `Unsupported language: ${languageId}`,
        language: 'unknown',
        success: false,
        errorMessage: `Unsupported language: ${languageId}`,
      };
    }

    try {
      const tree = await this.treeFor(text, grammar, ctx);
      if (!tree) {
        return {
          segments: [],
          speechText: 'Could not parse the file.',
          language: grammar.id,
          success: false,
          errorMessage: 'Tree-sitter parse returned null',
        };
      }

      const rootNode = rootNodeOf(tree);
      // VS Code reports columns in UTF-16 code units; tree-sitter expects
      // byte columns. Convert so non-ASCII code still resolves correctly.
      const rawLines = normalizeText(text).split('\n');
      const byteColumn = Buffer.byteLength(
        (rawLines[line] ?? '').slice(0, column),
        'utf8'
      );
      const nodeAtCursor = rootNode.namedDescendantForPosition({
        row: line,
        column: byteColumn,
      });
      if (!nodeAtCursor) {
        return {
          segments: [],
          speechText: 'No node found at the cursor.',
          language: grammar.id,
          success: false,
          errorMessage: 'No node found at cursor',
        };
      }

      // Walk up to the nearest function/class landmark
      let target: SyntaxNode | null = nodeAtCursor;
      while (target) {
        const cls = CONSTRUCT_CLASSES[target.type];
        if (cls && (cls.family === 'function' || cls.family === 'class')) {
          break;
        }
        target = target.parent;
      }
      if (!target) {
        return {
          segments: [],
          speechText: 'No function or class at the cursor.',
          language: grammar.id,
          success: false,
          errorMessage: 'No landmark found at cursor',
        };
      }

      return this.buildReadScript(
        text,
        languageId,
        target.startPosition.row,
        target.endPosition.row,
        ctx
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logError(`Read function error: ${message}`);
      return {
        segments: [],
        speechText: `Could not read the function: ${message}`,
        language: grammar.id,
        success: false,
        errorMessage: message,
      };
    }
  }

  /**
   * Find where an identifier is defined in the current file (rule-based,
   * fully local). Returns a spoken answer like "fetchData is defined on
   * line 12, inside function loadData."
   */
  async findDefinition(
    text: string,
    languageId: string,
    identifier: string,
    ctx?: ParseContext
  ): Promise<{
    found: boolean;
    line?: number;
    speechText: string;
    success: boolean;
    errorMessage?: string;
  }> {
    const grammar = grammarForLanguageId(languageId);
    if (!grammar) {
      return {
        found: false,
        speechText: `Unsupported language: ${languageId}`,
        success: false,
        errorMessage: `Unsupported language: ${languageId}`,
      };
    }

    if (!identifier) {
      return {
        found: false,
        speechText: 'No identifier under the cursor.',
        success: false,
        errorMessage: 'Empty identifier',
      };
    }

    try {
      const tree = await this.treeFor(text, grammar, ctx);
      if (!tree) {
        return {
          found: false,
          speechText: 'Could not parse the file.',
          success: false,
          errorMessage: 'Tree-sitter parse returned null',
        };
      }

      const rootNode = rootNodeOf(tree);
      let definition:
        | { line: number; kind: string; context: string }
        | undefined;

      // Nearest enclosing function/class name for context
      const enclosingName = (node: SyntaxNode): string => {
        let cur: SyntaxNode | null = node.parent;
        while (cur) {
          const cls = CONSTRUCT_CLASSES[cur.type];
          if (cls && (cls.family === 'function' || cls.family === 'class')) {
            const n = findConstructName(cur);
            if (n) return n;
          }
          cur = cur.parent;
        }
        return '';
      };

      const walk = (node: SyntaxNode): void => {
        if (definition) return;
        const cls = CONSTRUCT_CLASSES[node.type];

        // Function / class / method with a matching name
        if (
          cls &&
          (cls.family === 'function' || cls.family === 'class') &&
          findConstructName(node) === identifier
        ) {
          definition = {
            line: node.startPosition.row + 1,
            kind: cls.label,
            context: enclosingName(node),
          };
          return;
        }

        // Named parameters of a function
        if (cls && cls.family === 'function') {
          const params = node.childForFieldName('parameters');
          if (params) {
            for (const p of params.namedChildren) {
              if (p.text.trim() === identifier) {
                definition = {
                  line: p.startPosition.row + 1,
                  kind: 'parameter',
                  context: findConstructName(node),
                };
                return;
              }
            }
          }
        }

        // Variable / assignment declarations: name field matches
        if (/declaration|assignment/.test(node.type)) {
          const nameChild = node.childForFieldName('name');
          if (nameChild && nameChild.text.trim() === identifier) {
            definition = {
              line: node.startPosition.row + 1,
              kind: 'variable',
              context: enclosingName(node),
            };
            return;
          }
        }

        for (const child of node.namedChildren) {
          walk(child);
        }
      };
      walk(rootNode);

      if (!definition) {
        return {
          found: false,
          speechText: `${identifier} is not defined in this file.`,
          success: true,
        };
      }

      const inside = definition.context
        ? `, inside ${definition.kind === 'parameter' ? 'the parameter list of function' : definition.kind} ${definition.context}`
        : '';
      const speechText =
        `${definition.kind === 'parameter' ? 'Parameter' : definition.kind} ${identifier} is defined on line ${definition.line}${inside}.`;
      return { found: true, line: definition.line, speechText, success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logError(`Find definition error: ${message}`);
      return {
        found: false,
        speechText: `Could not search for ${identifier}: ${message}`,
        success: false,
        errorMessage: message,
      };
    }
  }

  /**
   * Plain-language description of a construct block for the read script
   * and the file tour. Full human sentences, e.g.:
   *   - "This is the function fetchData, which takes 2 parameters: url,
   *     options, and returns the parsed list"
   *   - "This is the for loop over results, one item at a time"
   */
  private describeBlock(
    node: SyntaxNode,
    cls: ConstructClass,
    name: string
  ): string {
    return `This is ${this.describeConstructDetail(node, cls, name)}.`;
  }

  /**
   * Rich, human noun-phrase description of a construct (with article), e.g.
   * "the async function fetchData, which takes 2 parameters: url, a string,
   * and returns the parsed list" or "the for loop over results". Used for
   * GPS "now inside ..." announcements, the read script, and the file tour.
   */
  private describeConstructDetail(
    node: SyntaxNode,
    cls: ConstructClass,
    name: string
  ): string {
    if (cls.family === 'function') {
      return this.describeFunction(node, name);
    }
    if (cls.family === 'class') {
      return this.describeClass(node, cls, name);
    }
    if (cls.family === 'loop') {
      return this.describeLoop(node, cls);
    }
    if (cls.family === 'conditional') {
      return this.describeConditional(node, cls);
    }
    return `the ${cls.label}`;
  }

  /**
   * describeConstructDetail through the memo. Rich descriptions walk the
   * construct's whole body, so this makes the cursor-move hot path O(1)
   * after the first move per document version (see describeMemo).
   */
  private memoConstructDetail(
    ctx: ParseContext | undefined,
    node: SyntaxNode,
    cls: ConstructClass,
    name: string
  ): string {
    if (!ctx) return this.describeConstructDetail(node, cls, name);
    const key = `${ctx.uri}|${ctx.version}|${node.type}|${node.startPosition.row}:${node.startPosition.column}`;
    const hit = this.describeMemo.get(key);
    if (hit !== undefined) return hit;
    const detail = this.describeConstructDetail(node, cls, name);
    // Cheap bound: on overflow, drop the whole memo rather than maintain
    // LRU bookkeeping — a version-keyed map rebuilds naturally on edit.
    if (this.describeMemo.size >= this.describeMemoMax) {
      this.describeMemo.clear();
    }
    this.describeMemo.set(key, detail);
    return detail;
  }

  /**
   * "the class ApiClient, which extends BaseClient, with 4 methods: fetch,
   * save, delete, and retry" — the class's parent and its members, so a
   * blind developer knows what a class offers before entering it.
   *
   * The family is 'class' but the label varies (interface, struct, trait,
   * enum, implementation block...); the label is spoken, so an interface
   * is announced as "the interface User", not "the class User".
   */
  private describeClass(
    node: SyntaxNode,
    cls: ConstructClass,
    name: string
  ): string {
    const head = `the ${cls.label}${name ? ` ${name}` : ''}`;
    // What this class extends (JS/TS class_heritage, Python superclasses,
    // Go embedded types). First named type wins; "implements" is skipped.
    let heritage = '';
    const heritageNode =
      node.childForFieldName('class_heritage') ??
      node.childForFieldName('superclasses');
    if (heritageNode) {
      // Strip the "extends"/"implements" keywords and any implements clause,
      // so "class Foo extends Bar implements IBaz" speaks as "which extends Bar".
      const text = heritageNode.text
        .replace(/^extends\s+/i, '')
        .replace(/^implements\s+/i, '')
        .split(/\s+implements\s+/i)[0]
        .split(/\s+extends\s+/i)[0]
        .trim();
      const first = text.split(',').map((s) => s.trim()).filter(Boolean)[0] ?? '';
      const words = first ? this.typeWords(first) : '';
      if (words) heritage = `, which extends ${words}`;
    }

    // Methods declared directly inside the class (not inherited). Nested
    // classes and method bodies are never descended into, so their members
    // don't get attributed to this class.
    const methods: string[] = [];
    const walk = (n: SyntaxNode): void => {
      const c = CONSTRUCT_CLASSES[n.type];
      if (n !== node && c && (c.family === 'function' || c.family === 'class')) {
        if (c.family === 'function') {
          const m = findConstructName(n);
          if (m) {
            // Python's constructor is named __init__; speak it as "constructor".
            const label = m === '__init__' ? 'constructor' : m;
            if (!methods.includes(label)) methods.push(label);
          }
        }
        return; // don't descend into method or nested-class bodies
      }
      for (const child of n.namedChildren) {
        walk(child);
      }
    };
    walk(node);
    const shown = methods.slice(0, 4);
    const methodPart =
      methods.length === 0
        ? ''
        : `, with ${methods.length} method${methods.length === 1 ? '' : 's'}: ${shown.join(', ')}${methods.length > shown.length ? `, and ${methods.length - shown.length} more` : ''}`;

    return `${head}${heritage}${methodPart}`;
  }

  /**
   * Short spoken detail for an outline entry, so the audio map and outline
   * speech say what a definition is about, not just its name. Functions:
   * "takes 2 parameters: url, options". Classes: "has 4 methods".
   */
  private outlineDetail(node: SyntaxNode, cls: ConstructClass): string {
    if (cls.family === 'function') {
      const params = node.childForFieldName('parameters');
      const names: string[] = [];
      if (params) {
        for (const p of params.namedChildren) {
          const id = findIdentifierIn(p);
          if (id) names.push(id);
        }
      }
      if (names.length === 0) return 'takes no parameters';
      return `takes ${names.length} parameter${names.length === 1 ? '' : 's'}: ${names.join(', ')}`;
    }
    if (cls.family === 'class') {
      // Count methods consistently with describeClass (functions only, and
      // never members of nested classes or method bodies).
      let count = 0;
      const walk = (n: SyntaxNode): void => {
        const c = CONSTRUCT_CLASSES[n.type];
        if (n !== node && c && (c.family === 'function' || c.family === 'class')) {
          if (c.family === 'function') count++;
          return; // don't descend into method or nested-class bodies
        }
        for (const child of n.namedChildren) {
          walk(child);
        }
      };
      walk(node);
      return count > 0 ? `has ${count} method${count === 1 ? '' : 's'}` : '';
    }
    return '';
  }

  /**
   * Full human description of a function: what kind it is (async, arrow,
   * generator, method, constructor), its parameters with declared types,
   * what it returns (value + declared type), and a short summary of what
   * its body does (which functions it calls, its loops and conditionals).
   * E.g. "the async function fetchData, which takes 2 parameters: url, a
   * string, and options, an object, and returns the parsed list, typed as
   * a Promise of User, calls fetch and filter".
   */
  private describeFunction(node: SyntaxNode, name: string): string {
    const t = node.type;
    const isCtor = name === 'constructor' || name === '__init__';
    const head = isCtor
      ? 'the constructor'
      : `the ${this.functionKind(node)}${name ? ` ${name}` : ''}`;

    // Parameters, each with its declared type when the code provides one
    // ("url, a string"), so the listener knows what to pass.
    const params = node.childForFieldName('parameters');
    const paramParts: string[] = [];
    if (params) {
      for (const p of params.namedChildren) {
        const id = findIdentifierIn(p);
        if (!id) continue;
        const type = this.parameterType(p);
        paramParts.push(type ? `${id}, ${this.aOrAn(type)} ${type}` : id);
      }
    }
    const paramPart =
      paramParts.length === 0
        ? 'which takes no parameters'
        : `which takes ${paramParts.length} parameter${paramParts.length === 1 ? '' : 's'}: ${paramParts.join(', ')}`;

    // What it produces: the return value, plus the declared return type
    // when the code annotates one ("returns the parsed list, typed as a
    // Promise of User").
    const returns = this.findReturnValue(node);
    const returnTypeNode =
      node.childForFieldName('return_type') ?? node.childForFieldName('result');
    const returnType = returnTypeNode ? this.typeWords(returnTypeNode.text) : '';
    const article = this.aOrAn(returnType);
    const returnPart = returns && returnType
      ? `, and returns ${returns}, typed as ${article} ${returnType}`
      : returns
        ? `, and returns ${returns}`
        : returnType
          ? `, and returns ${article} ${returnType}`
          : '';

    // What the body does: the functions it calls (up to 3), and how many
    // loops and conditionals it contains.
    const body = this.summarizeBody(node);
    const bodyParts: string[] = [];
    if (body.calls.length > 0) bodyParts.push(`calls ${body.calls.join(', ')}`);
    if (body.loops > 0) bodyParts.push(`has ${body.loops} loop${body.loops === 1 ? '' : 's'}`);
    if (body.conditionals > 0) {
      bodyParts.push(`has ${body.conditionals} condition${body.conditionals === 1 ? '' : 's'}`);
    }
    const bodyPart =
      bodyParts.length > 0 ? `, and ${bodyParts.join('; ')}` : '';

    return `${head}, ${paramPart}${returnPart}${bodyPart}`;
  }

  /**
   * What kind of function this is, as plain words: "function", "arrow
   * function", "async function", "generator function", "method".
   */
  private functionKind(node: SyntaxNode): string {
    const t = node.type;
    const isAsync = /^async\b/.test(node.text.trim());
    const isArrow = t === 'arrow_function';
    const isGenerator = /generator/.test(t);
    const isMethod =
      /method/.test(t) || t === 'method' || t === 'singleton_method';
    let kind: string;
    if (isMethod) kind = 'method';
    else if (isArrow) kind = 'arrow function';
    else if (isGenerator) kind = 'generator function';
    else kind = 'function';
    return isAsync ? `async ${kind}` : kind;
  }

  /**
   * A parameter's declared type as spoken words, or '' when untyped.
   * Works across grammars via the parameter node's 'type' field (TS
   * type_annotation ": string", Go/Rust/C type identifiers, Python
   * typed_parameter). Generics are humanized ("Promise of User").
   */
  private parameterType(p: SyntaxNode): string {
    const typeNode = p.childForFieldName('type');
    if (!typeNode) return '';
    return this.typeWords(typeNode.text);
  }

  /**
   * Humanize a type annotation for speech: "Promise<User>" → "Promise of
   * User", "string[]" → "string array". Never leaves angle brackets or
   * colons in the narration.
   */
  private typeWords(text: string): string {
    let s = text.trim().replace(/^[:\s]+/, '').replace(/^->\s*/, '');
    // Handle one level of generics (most code); leftovers are stripped below.
    s = s.replace(/<([^<>]*)>/g, ' of $1');
    s = s.replace(/\[\]/g, ' array');
    s = s.replace(/[<>]/g, ' ').replace(/,/g, ' and ').replace(/\|/g, ' or ');
    return this.textToWords(s);
  }

  /**
   * "a" or "an" for a spoken word, so types read naturally ("a string",
   * "an object"). Handles the common consonant-sound vowels that would
   * otherwise be jarring in speech: "a User", "a URL", "an hour".
   */
  private aOrAn(word: string): string {
    const w = word.toLowerCase();
    if (/^(hour|honest|heir|herb)/.test(w)) return 'an';
    if (/^(user|url|unix|unique|unit|union|us|one|web|eu|euler)/.test(w)) {
      return 'a';
    }
    return /^[aeiou]/i.test(word) ? 'an' : 'a';
  }

  /**
   * Quick behavioral summary of a function body: which functions it calls
   * (up to 3, deduped) and how many loops/conditionals it contains. Does
   * not descend into nested functions or classes, so closures stay private.
   */
  private summarizeBody(node: SyntaxNode): {
    calls: string[];
    loops: number;
    conditionals: number;
  } {
    const calls: string[] = [];
    let loops = 0;
    let conditionals = 0;
    const walk = (n: SyntaxNode): void => {
      const cls = CONSTRUCT_CLASSES[n.type];
      if (n !== node && cls && (cls.family === 'function' || cls.family === 'class')) {
        return; // don't descend into nested functions/classes
      }
      if (cls?.family === 'loop') loops++;
      if (cls?.family === 'conditional') conditionals++;
      if (/call/.test(n.type)) {
        const funcChild = n.childForFieldName('function') ?? n.namedChildren[0];
        let callName = '';
        if (funcChild) {
          if (/member_expression/.test(funcChild.type)) {
            callName = funcChild.childForFieldName('property')?.text.trim() ?? '';
          } else {
            callName = findIdentifierIn(funcChild) || funcChild.text.trim();
          }
        }
        // Ruby instance/class vars (@store, @@count) and predicate/bang
        // methods (block_given?, save!) would garble through TTS — speak
        // them without sigils or trailing '?'/'!'.
        const spoken = callName.replace(/^[@$]+/, '').replace(/[?!]$/g, '');
        if (spoken && spoken !== 'console' && !calls.includes(spoken)) {
          calls.push(spoken);
        }
      }
      for (const child of n.namedChildren) {
        walk(child);
      }
    };
    walk(node);
    return { calls: calls.slice(0, 3), loops, conditionals };
  }

  /**
   * Search a function body for its first return value and speak it as words
   * ("the parsed list"), so narration says what the function produces.
   * Stops at nested functions/classes so closures don't leak their returns.
   */
  private findReturnValue(node: SyntaxNode): string {
    const walk = (n: SyntaxNode): string => {
      if (/return/.test(n.type)) {
        const val = n.childForFieldName('value') ?? n.namedChildren[0];
        if (val) {
          const words = this.textToWords(val.text);
          if (words) return words;
        }
      }
      const inner = CONSTRUCT_CLASSES[n.type];
      if (
        inner &&
        n !== node &&
        (inner.family === 'function' || inner.family === 'class')
      ) {
        return ''; // don't descend into nested functions/classes
      }
      for (const child of n.namedChildren) {
        const found = walk(child);
        if (found) return found;
      }
      return '';
    };
    return walk(node);
  }

  /**
   * Natural phrase for a loop, e.g. "the for loop over results, one item
   * at a time" or "the while loop, which keeps going while i less than 10".
   */
  private describeLoop(node: SyntaxNode, cls: ConstructClass): string {
    const t = node.type;
    // Rust's while-let ("while let Some(x) = iter.next()") binds a pattern,
    // not an iterable — "which keeps going while Some x".
    if (t === 'while_let_expression') {
      const pat = node.childForFieldName('pattern');
      const words = pat ? this.textToWords(pat.text) : '';
      if (words) return `the while-let loop, which keeps going while ${words}`;
    }
    // What the loop iterates over, whatever the grammar calls it:
    // JS/TS for_of/for_in use 'right', Python for_statement uses 'right',
    // Rust for_expression uses 'value', Ruby for uses 'right'.
    const iterNode =
      node.childForFieldName('right') ?? node.childForFieldName('value');
    if (iterNode) {
      const coll = this.textToWords(iterNode.text);
      if (coll) return `the for loop, going through ${coll} one item at a time`;
    }
    const cond = node.childForFieldName('condition');
    if (cond) {
      const words = this.textToWords(cond.text);
      if (words) {
        // The label carries the exact loop kind ("for loop", "while loop",
        // "until loop", "do-while loop") — never hardcode a generic "loop".
        return `the ${cls.label}, which keeps going while ${words}`;
      }
    }
    if (t === 'do_statement') return 'the do-while loop, which runs at least once';
    return `the ${cls.label}`;
  }

  /**
   * Natural phrase for a conditional, e.g.
   * "the if statement, which checks whether the response is valid". The
   * label carries the exact kind ("if statement", "unless statement",
   * "while statement") so Ruby's unless is never announced as an if.
   */
  private describeConditional(
    node: SyntaxNode,
    cls: ConstructClass
  ): string {
    const t = node.type;
    if (t === 'else_clause' || t === 'else') {
      return 'the else clause, when the condition is false';
    }
    if (t === 'elif_clause' || t === 'elsif') {
      const cond = node.childForFieldName('condition');
      const words = cond ? this.textToWords(cond.text) : '';
      return words
        ? `the else-if clause, which checks whether ${words}`
        : 'the else-if clause, when the first condition is false';
    }
    // Rust's if-let has no 'condition' field — the bound value lives in
    // 'pattern' ("if let Some(data) = ..." → "which checks whether Some data").
    const cond =
      node.childForFieldName('condition') ?? node.childForFieldName('pattern');
    if (cond) {
      const words = this.textToWords(cond.text);
      return words
        ? `the ${cls.label}, which checks whether ${words}`
        : `the ${cls.label}, which checks a condition`;
    }
    return `the ${cls.label}, which checks a condition`;
  }

  /**
   * Paraphrase a leaf statement into short plain English. Returns null for
   * container nodes that should be descended into instead of read directly.
   * Never emits raw symbols — "Calls fetchData with 2 arguments", not
   * "fetchData(url, options);".
   */
  private paraphraseNode(node: SyntaxNode): string | null {
    const t = node.type;

    // Structural containers are never read as leaves
    if (t === 'statement_block' || t === 'compound_statement' || t === 'block') {
      return null;
    }

    const isLeafish =
      node.namedChildren.length === 0 ||
      /statement|declaration|declarator|comment|expression|assignment|call|argument|return|import|export|throw|new_expression|binary|unary|ternary|member|string|pair|await/.test(
        t
      );
    if (!isLeafish) return null;

    // Comments → "Comment: todo fix this"
    if (/comment/.test(t)) {
      const text = this.textToWords(node.text.replace(/^[#/\*]+\s?/, ''));
      return text ? `Comment: ${text}` : null;
    }

    // Return → "Returns the parsed list"
    if (/return/.test(t)) {
      const val = node.childForFieldName('value') ?? node.namedChildren[0];
      const words = val ? this.textToWords(val.text) : '';
      return words ? `Returns ${words}` : 'Returns';
    }

    // JS/TS declarator (const data = fetch()) → "Declares data, set to the
    // result of calling fetch". The cursor usually lands here when clicked
    // inside a declaration, so this branch matters as much as the wrapper.
    if (/declarator/.test(t)) {
      // C-family init_declarator keeps the name in a nested 'declarator'
      // field (int v = ...), so fall back to it when 'name' is absent.
      const nameNode =
        node.childForFieldName('name') ?? node.childForFieldName('declarator');
      const rawName = nameNode ? nameNode.text.trim() : '';
      // Destructuring (const { a, b } = obj) never leaks '{'/'[': speak the
      // first bound identifier instead of the raw pattern.
      const name =
        /[[\]{}]/.test(rawName) && nameNode
          ? findIdentifierIn(nameNode)
          : rawName;
      if (name) {
        const valueDesc = this.describeAssignedValue(
          node.childForFieldName('value')
        );
        return valueDesc
          ? `Declares ${name}, set to ${valueDesc}`
          : `Declares ${name}`;
      }
      return this.shortWords(node.text, 'Declares a variable');
    }

    // Variable declaration → "Declares data, set to the result of calling fetch"
    if (/variable_declaration|lexical_declaration/.test(t)) {
      const nameChild = node.childForFieldName('name');
      const name = nameChild ? nameChild.text.trim() : '';
      // JS/TS: the name lives on the inner variable_declarator.
      const declarator = node.namedChildren.find((c) =>
        /declarator/.test(c.type)
      );
      const innerName = declarator ? declarator.childForFieldName('name') : null;
      const rawInner = innerName ? innerName.text.trim() : '';
      // Destructuring (const { a, b } = obj) never leaks '{'/'[': speak the
      // first bound identifier instead of the raw pattern.
      const inner =
        /[[\]{}]/.test(rawInner) && innerName
          ? findIdentifierIn(innerName)
          : rawInner;
      const finalName = name || inner;
      if (finalName) {
        const valueDesc = this.describeAssignedValue(
          declarator ? declarator.childForFieldName('value') : null
        );
        return valueDesc
          ? `Declares ${finalName}, set to ${valueDesc}`
          : `Declares ${finalName}`;
      }
      return this.shortWords(node.text, 'Declares a variable');
    }

    // Rust: let count = 5 → "Declares count, set to 5"
    if (/let_declaration/.test(t)) {
      const pattern = node.childForFieldName('pattern');
      const name = pattern ? findIdentifierIn(pattern) : '';
      const valueDesc = this.describeAssignedValue(
        node.childForFieldName('value')
      );
      if (name) {
        return valueDesc
          ? `Declares ${name}, set to ${valueDesc}`
          : `Declares ${name}`;
      }
      return this.shortWords(node.text, 'Declares a variable');
    }

    // Go: x := 5 → "Declares x, set to 5"
    if (/short_var_declaration/.test(t)) {
      const lhs = node.childForFieldName('left');
      const name = lhs ? findIdentifierIn(lhs) : '';
      const valueDesc = this.describeAssignedValue(
        node.childForFieldName('right')
      );
      if (name) {
        return valueDesc
          ? `Declares ${name}, set to ${valueDesc}`
          : `Declares ${name}`;
      }
      return this.shortWords(node.text, 'Declares a variable');
    }

    // Go: var x int = 5 → name/value live on the inner var_spec.
    if (/var_declaration/.test(t)) {
      const spec = node.namedChildren.find((c) => /var_spec/.test(c.type));
      if (spec) {
        const nameNode = spec.childForFieldName('name');
        const name = nameNode ? nameNode.text.trim() : '';
        if (name) {
          const valueDesc = this.describeAssignedValue(
            spec.childForFieldName('value')
          );
          return valueDesc
            ? `Declares ${name}, set to ${valueDesc}`
            : `Declares ${name}`;
        }
      }
      return this.shortWords(node.text, 'Declares a variable');
    }

    // Assignment → "Sets data to the result of calling fetch"
    if (/assignment/.test(t)) {
      const lhs = node.childForFieldName('left');
      const name = lhs ? this.assigneeName(lhs) : '';
      const valueDesc = this.describeAssignedValue(
        node.childForFieldName('right')
      );
      return name
        ? valueDesc
          ? `Sets ${name} to ${valueDesc}`
          : `Sets ${name}`
        : this.shortWords(node.text, 'Assigns a value');
    }

    // Call → "Calls fetchData with 2 arguments" / "Calls log on console"
    if (/call/.test(t)) {
      return this.describeCall(node);
    }

    // Go defer → "Defers Close on f" (the deferred call, spoken as a defer)
    if (/defer/.test(t)) {
      const inner = node.namedChildren[0];
      const desc =
        inner && /call/.test(inner.type) ? this.describeCall(inner) : '';
      if (desc) return desc.replace(/^Calls\s+/, 'Defers ');
      return this.shortWords(node.text, 'Defers a call');
    }

    // Go goroutine → "Starts worker with 1 argument: id" (a concurrent call)
    if (/go_statement/.test(t)) {
      const inner = node.namedChildren[0];
      const desc =
        inner && /call/.test(inner.type) ? this.describeCall(inner) : '';
      if (desc) return desc.replace(/^Calls\s+/, 'Starts ');
      return this.shortWords(node.text, 'Starts a goroutine');
    }

    // Await → "Waits for the result of ..."
    if (/await/.test(t)) {
      const inner = node.namedChildren[0];
      const words = inner ? this.textToWords(inner.text) : '';
      return words ? `Waits for ${words}` : 'Waits for an async operation';
    }

    // Throw → "Throws an error"
    if (/throw/.test(t)) {
      const val = node.childForFieldName('value') ?? node.namedChildren[0];
      const words = val ? this.textToWords(val.text) : '';
      return words ? `Throws ${words}` : 'Throws an error';
    }

    // Import → "Imports vscode from vscode" / "Imports os" /
    // "Imports path from os" (Python)
    if (/import/.test(t) && t !== 'import_clause' && t !== 'named_imports') {
      const src = node.childForFieldName('source');
      if (src) {
        const module = this.textToWords(src.text);
        return module ? `Imports ${module}` : 'Imports something';
      }
      // Python "from os import path" → "Imports path from os"
      if (t === 'import_from_statement') {
        const mod = node.childForFieldName('module_name');
        const module = mod ? this.textToWords(mod.text) : '';
        const names = node.namedChildren
          .filter((c) => /identifier|dotted_name|aliased_import/.test(c.type) && c !== mod)
          .map((c) => this.textToWords(c.text))
          .filter(Boolean);
        if (module && names.length > 0) return `Imports ${names.join(', ')} from ${module}`;
        if (module) return `Imports from ${module}`;
      }
      const rest = this.textToWords(node.text)
        .replace(/^(import|from|use)\s+/, '')
        .trim();
      return rest ? `Imports ${rest}` : 'Imports something';
    }

    // Rust use → "Uses HashMap from std collections"
    if (/use_declaration/.test(t)) {
      const cleaned = this.textToWords(node.text)
        .replace(/^use\s+/, '')
        .trim();
      if (!cleaned) return 'Uses something';
      const parts = cleaned.split(' ').filter(Boolean);
      const last = parts.pop() ?? '';
      if (last && parts.length > 0) return `Uses ${last} from ${parts.join(' ')}`;
      return last ? `Uses ${last}` : 'Uses something';
    }

    // Export → "Exports foo"
    if (/export/.test(t)) {
      const decl = node.namedChildren.find((c) =>
        /declaration|class|function/.test(c.type)
      );
      const name = decl ? findConstructName(decl) : '';
      return name ? `Exports ${name}` : 'Exports something';
    }

    // Type alias → "Type alias Foo equals string or number" (TS)
    if (/type_alias/.test(t)) {
      const nameNode = node.childForFieldName('name');
      const name = nameNode ? nameNode.text.trim() : '';
      const value = node.childForFieldName('value');
      // typeWords (not textToWords): unions read "or" and generics/arrays
      // humanize — plain textToWords would drop the '|' entirely.
      const words = value ? this.typeWords(value.text) : '';
      if (name && words) return `Type alias ${name} equals ${words}`;
      if (name) return `Type alias ${name}`;
      return this.shortWords(node.text, 'A type alias');
    }

    // new X(...) → "Creates a new X"
    if (/new_expression/.test(t)) {
      const ctor = this.findFirstOfType(node, /identifier/);
      const name = ctor ? ctor.text.trim() : '';
      return name ? `Creates a new ${name}` : 'Creates a new object';
    }

    // obj.prop → "prop of obj"
    if (/member_expression/.test(t)) {
      const obj = node.childForFieldName('object');
      const prop = node.childForFieldName('property');
      const o = obj ? this.textToWords(obj.text) : '';
      const p = prop ? prop.text.trim() : '';
      if (p && o) return `${p} of ${o}`;
      if (p) return p;
    }

    // a ? b : c → "If a, then b, otherwise c"
    if (/ternary_expression/.test(t)) {
      const cond = node.childForFieldName('condition');
      const cons = node.childForFieldName('consequence');
      const alt = node.childForFieldName('alternative');
      const c = cond ? this.textToWords(cond.text) : '';
      const y = cons ? this.textToWords(cons.text) : '';
      const n = alt ? this.textToWords(alt.text) : '';
      return `If ${c || 'a condition'}, then ${y || 'one value'}, otherwise ${n || 'another value'}`;
    }

    // Binary expression as a statement leaf → "Checks whether a plus b"
    if (/binary_expression/.test(t)) {
      const words = this.textToWords(node.text);
      return words ? `Checks whether ${words}` : 'Checks a condition';
    }

    // Unary → "Not x" / "Negates x"
    if (/unary_expression/.test(t)) {
      const arg = node.namedChildren[0];
      const words = arg ? this.textToWords(arg.text) : '';
      const isNot = node.text.trim().startsWith('!');
      return words ? `${isNot ? 'Not' : 'Negates'} ${words}` : null;
    }

    // String literal → "The string hello"
    if (/string/.test(t)) {
      const words = this.textToWords(node.text);
      return words ? `The string ${words}` : null;
    }

    // Object property pair → "key, set to value"
    if (/pair/.test(t)) {
      const key = node.childForFieldName('key');
      const val = node.childForFieldName('value');
      const k = key ? key.text.trim() : '';
      const v = val ? this.textToWords(val.text) : '';
      return k ? `${k}${v ? `, set to ${v}` : ''}` : null;
    }

    // Break / continue → plain intent
    if (/break/.test(t)) return 'Breaks out of the loop';
    if (/continue/.test(t)) return 'Continues to the next iteration';

    // Expression statement → a Python assignment ("data = fetch()") or an
    // inner call. The assignment is checked first so the narration says what
    // is being stored, not just the call on the right-hand side.
    if (/expression_statement/.test(t)) {
      const assign = node.namedChildren.find((c) =>
        /assignment/.test(c.type)
      );
      if (assign) {
        const lhs = assign.childForFieldName('left');
        const name = lhs ? this.assigneeName(lhs) : '';
        const valueDesc = this.describeAssignedValue(
          assign.childForFieldName('right')
        );
        if (name) {
          return valueDesc
            ? `Sets ${name} to ${valueDesc}`
            : `Sets ${name}`;
        }
      }
      const call = this.findFirstOfType(node, /call/);
      if (call) return this.describeCall(call);
      return this.shortWords(node.text);
    }

    // Anything else small → short spoken words (never raw punctuation)
    return this.shortWords(node.text);
  }

  /**
   * "Calls fetchData with 2 arguments to fetch data" /
   * "Calls log on console with 1 argument" /
   * "Requires json" (Ruby) /
   * "Calls sendRequest to send data".
   * Method calls (obj.method) name the property and the owning object so
   * the listener knows WHAT is being called ON WHAT.
   */
  private describeCall(node: SyntaxNode): string {
    const funcChild = node.childForFieldName('function') ?? node.namedChildren[0];
    let name = '';
    let target = '';
    if (funcChild) {
      // JS/TS member_expression, Go selector_expression (f.Close), and
      // Rust field_expression (cache.get) all carry object + property.
      // Without this, Go/Rust method calls narrated as "Calls f" — the
      // target vanished and only the receiver was spoken.
      if (/member_expression|selector_expression|field_expression/.test(funcChild.type)) {
        const obj =
          funcChild.childForFieldName('object') ??
          funcChild.childForFieldName('operand') ??
          funcChild.childForFieldName('value');
        const prop =
          funcChild.childForFieldName('property') ??
          funcChild.childForFieldName('field');
        name = prop ? prop.text.trim() : findIdentifierIn(funcChild);
        target = obj ? findIdentifierIn(obj) || obj.text.trim() : '';
      } else {
        name = findIdentifierIn(funcChild) || funcChild.text.trim();
      }
    }    // Ruby require/require_relative → "Requires json"
    if ((name === 'require' || name === 'require_relative') && !target) {
      const args = node.childForFieldName('arguments');
      const first = args?.namedChildren[0];
      const module = first ? this.textToWords(first.text) : '';
      return module ? `Requires ${module}` : 'Requires a module';
    }

    // Console logging / print statements → describe what gets printed, so a
    // blind developer hears the program's actual output ("Logs Hello to the
    // console"), not just "Calls log on console".
    const isConsoleLog =
      target === 'console' && /^(log|info|debug)$/.test(name);
    const isConsoleError =
      target === 'console' && /^(warn|error)$/.test(name);
    const isPlainPrint =
      !target && /^(print|println|printf|puts|p)$/.test(name);
    if (isConsoleLog || isConsoleError || isPlainPrint) {
      const args = node.childForFieldName('arguments');
      const first = args?.namedChildren[0];
      const content = first ? this.stringLiteralWords(first) : '';
      if (content) {
        if (isConsoleError) return `Logs an error: ${content}, to the console`;
        if (isConsoleLog) return `Logs ${content} to the console`;
        return `Prints ${content}`;
      }
      if (isConsoleError) return 'Logs an error message to the console';
      if (isConsoleLog) return 'Logs a message to the console';
      if (isPlainPrint) return 'Prints a message';
    }

    const args = node.childForFieldName('arguments');
    const argCount = args ? args.namedChildren.length : 0;
    // Name simple arguments (identifiers, strings, numbers, booleans) so the
    // listener hears WHAT is passed: "Calls fetch with 2 arguments: url and
    // options". A complex argument (object, nested call) drops the naming so
    // narration never reads symbol soup.
    const argNames: string[] = [];
    if (args) {
      for (const a of args.namedChildren) {
        const id = findIdentifierIn(a);
        if (id && a.namedChildren.length <= 1) {
          argNames.push(id);
          continue;
        }
        const lit = this.stringLiteralWords(a);
        if (lit) {
          argNames.push(lit);
          continue;
        }
        const words = this.textToWords(a.text);
        if (words && words.length <= 30 && /^[a-z0-9 ]+$/i.test(words)) {
          argNames.push(words);
          continue;
        }
        argNames.length = 0; // complex argument — drop naming entirely
        break;
      }
    }
    const targetWords = target === 'this' ? 'the current object' : target;
    const base = name
      ? target
        ? `Calls ${name} on ${targetWords}`
        : `Calls ${name}`
      : 'Calls a function';
    // Only add the intent hint for bare function calls, not method calls.
    const hint =
      name && !target
        ? CALL_VERBS[Object.keys(CALL_VERBS).find((k) => name.toLowerCase().startsWith(k)) ?? '']
        : undefined;
    const argPart =
      argCount > 0
        ? ` with ${argCount} argument${argCount === 1 ? '' : 's'}${argNames.length > 0 ? `: ${argNames.join(', ')}` : ''}`
        : '';
    return `${base}${argPart}${hint ? ` to ${hint}` : ''}`;
  }

  /**
   * Describe the value assigned to a variable in plain words: "the result of
   * calling fetch", "a new ApiClient", "5", "the string hello". Returns ''
   * when the value can't be described simply. Used by declaration and
   * assignment narration so a blind developer hears WHAT is stored, not just
   * that a variable was set.
   */
  private describeAssignedValue(node: SyntaxNode | null): string {
    if (!node) return '';
    const t = node.type;
    // Call → "the result of calling fetch"
    if (/call/.test(t)) {
      const funcChild = node.childForFieldName('function') ?? node.namedChildren[0];
      let callName = '';
      if (funcChild) {
        if (/member_expression/.test(funcChild.type)) {
          callName =
            funcChild.childForFieldName('property')?.text.trim() ?? '';
        } else {
          callName = findIdentifierIn(funcChild) || funcChild.text.trim();
        }
      }
      return callName
        ? `the result of calling ${callName}`
        : 'the result of a function call';
    }
    // new X(...) → "a new ApiClient"
    if (/new_expression/.test(t)) {
      const ctor = this.findFirstOfType(node, /identifier/);
      const ctorName = ctor ? ctor.text.trim() : '';
      return ctorName ? `a new ${ctorName}` : 'a new object';
    }
    // await → "the awaited result of calling fetch" (never "the awaited the
    // result" / "the awaited a new Foo", so the inner value's leading
    // article is stripped).
    if (/await/.test(t)) {
      const inner = node.namedChildren[0];
      if (inner) {
        const words = this.describeAssignedValue(inner);
        if (words) return `the awaited ${words.replace(/^(the|a|an)\s+/, '')}`;
      }
      return 'an awaited result';
    }
    // String literal → "the string hello"
    if (/string/.test(t)) {
      const words = this.stringLiteralWords(node);
      return words ? `the string ${words}` : 'a string';
    }
    // Numbers / booleans / null / simple identifiers → "5", "true", "count"
    const words = this.textToWords(node.text);
    if (words && words.length <= 60 && !/[{}()]/.test(words)) {
      return words;
    }
    return '';
  }

  /** First descendant (or self) whose type matches, depth-first. */
  /**
   * Spoken name for an assignment target. Computed members (e.g. TS enum
   * reverse maps: CommentState[CommentState["Active"] = 0]) must never
   * leak brackets or quotes into narration, so bracket-heavy targets are
   * reduced to plain words instead of read as raw text.
   */
  private assigneeName(lhs: SyntaxNode): string {
    const raw = lhs.text.trim();
    // Brackets (TS enum reverse maps) and Ruby/Perl sigils (@, $) must
    // never leak into narration: "CommentState[...]" or "@argv" would
    // otherwise be read as symbol soup.
    if (/[[\]"'`@$()]/.test(raw)) {
      return (
        this.shortWords(raw) ??
        raw.replace(/[[\]"'`]/g, ' ').replace(/\s+/g, ' ').trim()
      );
    }
    return raw;
  }

  private findFirstOfType(node: SyntaxNode, pattern: RegExp): SyntaxNode | null {
    if (pattern.test(node.type)) return node;
    for (const child of node.namedChildren) {
      const found = this.findFirstOfType(child, pattern);
      if (found) return found;
    }
    return null;
  }

  /**
   * If a node is a string/template literal, return its words
   * ("Hello, World!" → "Hello World"); otherwise ''.
   */
  private stringLiteralWords(node: SyntaxNode): string {
    if (/string|template/.test(node.type)) {
      return this.textToWords(node.text);
    }
    return '';
  }

  /**
   * Convert raw code text into spoken words: strip quotes and punctuation,
   * translate operators ("x > 5" → "x greater than 5", "a + b" → "a plus
   * b"), collapse spaces. Never leaves raw symbol soup for the listener.
   */
  private textToWords(text: string): string {
    let out = text.replace(/\s+/g, ' ').replace(/["'`]/g, '').trim();
    for (const [re, word] of OPERATOR_WORDS) {
      out = out.replace(re, ` ${word} `);
    }
    out = out
      // Also strip remaining symbol soup ($, #, @, &, |, ^, ~, backslashes
      // from regex literals, etc.) so a template literal like
      // `Hi ${this.name}` never reads as "dollar" and a regex like
      // /\/if\+/g never reads "slash backslash".
      .replace(/[{}()\[\];,.:$#@&|^~\\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return out;
  }

  /** Short spoken form of a node's text, or a fallback if it's too long. */
  private shortWords(text: string, fallback?: string): string | null {
    const words = this.textToWords(text);
    if (!words) return null;
    if (words.length > 100) return fallback ?? null;
    if (/^[\s.,;!?]+$/.test(words)) return null;
    return words;
  }

  /**
   * Extract the imports of a file as short plain words ("vscode", "fs"),
   * used by the codebase tour to announce what each file depends on.
   * Pure AST walk — no raw code is spoken.
   */
  async extractImports(
    text: string,
    languageId: string,
    ctx?: ParseContext
  ): Promise<string[]> {
    const grammar = grammarForLanguageId(languageId);
    if (!grammar) return [];
    try {
      const tree = await this.treeFor(text, grammar, ctx);
      if (!tree) return [];
      const rootNode = rootNodeOf(tree);
      const imports = new Set<string>();
      const collect = (node: SyntaxNode): void => {
        const t = node.type;
        const isImport =
          t === 'import_statement' ||
          t === 'import_from_statement' ||
          t === 'import_declaration' ||
          t === 'use_declaration' ||
          t === 'preproc_include';
        if (isImport) {
          // JS/TS/Go: the module lives in the 'source'/'path' field.
          const src = node.childForFieldName('source');
          if (src) {
            const m = this.textToWords(src.text);
            if (m && m.length <= 40) imports.add(m);
            return;
          }
          // Python "from os import path" → "path from os" (mirrors the
          // paraphraseNode phrasing so the tour matches line narration).
          if (t === 'import_from_statement') {
            const mod = node.childForFieldName('module_name');
            const module = mod ? this.textToWords(mod.text) : '';
            const names = node.namedChildren
              .filter(
                (c) =>
                  /identifier|dotted_name|aliased_import/.test(c.type) &&
                  c !== mod
              )
              .map((c) => this.textToWords(c.text))
              .filter(Boolean);
            if (module && names.length > 0) {
              imports.add(`${names.join(', ')} from ${module}`);
              return;
            }
            if (module) {
              imports.add(module);
              return;
            }
          }
          // Python/Rust/C: describe the whole node, minus the keyword.
          const words = this.textToWords(node.text);
          const cleaned = words.replace(/^(import|from|use|include)\s+/i, '');
          if (cleaned && cleaned.length <= 60) imports.add(cleaned);
          return;
        }
        // Ruby: require('json') / require_relative('./x')
        if (t === 'call') {
          const fn = node.childForFieldName('function');
          if (fn && /require/.test(fn.text)) {
            const args = node.childForFieldName('arguments');
            const arg = args?.namedChildren[0];
            if (arg) {
              const m = this.textToWords(arg.text);
              if (m && m.length <= 40) imports.add(m);
            }
          }
          return;
        }
        for (const child of node.namedChildren) collect(child);
      };
      collect(rootNode);
      return [...imports].slice(0, 10);
    } catch {
      return [];
    }
  }

  /**
   * Pre-load grammars for the given language IDs.
   * Useful for warming the cache without incurring parse-time latency.
   */
  async preloadGrammars(languageIds: string[]): Promise<void> {
    const seen = new Set<SupportedLanguage>();
    for (const langId of languageIds) {
      const grammar = grammarForLanguageId(langId);
      if (grammar && !seen.has(grammar.id)) {
        seen.add(grammar.id);
        try {
          await this.loadGrammar(grammar);
        } catch {
          // Silently skip pre-load failures (will load on demand)
        }
      }
    }
  }

  /**
   * Get a human-readable label for a supported language.
   */
  getLanguageLabel(languageId: string): string {
    const grammar = grammarForLanguageId(languageId);
    return grammar?.label ?? languageId;
  }

  /**
   * Paraphrase a single raw line of code into plain English, so even the
   * "speak current line" command never dumps raw symbols at the listener.
   *
   * Rather than parse AST nodes (which needs a loaded grammar), we do a
   * lightweight lexical paraphrase: calls, assignments, imports, returns,
   * and declarations are described in words. Unknown snippets fall back to
   * a restful description that never contains raw punctuation-heavy code.
   */
  async paraphraseLine(
    text: string,
    lineNumber: number,
    languageId: string
  ): Promise<string> {
    const trimmed = text.trim();
    if (!trimmed) {
      return `Line ${lineNumber + 1}: blank`;
    }

    // Try the AST route first: parse and speak the innermost statement.
    const grammar = grammarForLanguageId(languageId);
    if (grammar) {
      try {
        const parser = await this.loadGrammar(grammar);
        const tree = parser.parse(normalizeText(trimmed));
        const root = tree ? rootNodeOf(tree) : undefined;
        if (root) {
          // If the line is a construct header (function/class/loop/if),
          // speak its structured description ("Loop while i less than 10").
          const first = root.namedChildren[0];
          const firstCls = first ? CONSTRUCT_CLASSES[first.type] : undefined;
          if (first && firstCls && firstCls.family !== 'other') {
            return `Line ${lineNumber + 1}: ${this.describeBlock(first, firstCls, findConstructName(first))}`;
          }
          // Otherwise paraphrase the innermost statement so we speak the
          // action, not the whole expression wrapper.
          const leaf = this.innermostLeafish(root);
          const phrase = leaf ? this.paraphraseNode(leaf) : null;
          if (phrase) {
            return `Line ${lineNumber + 1}: ${phrase}`;
          }
        }
      } catch {
        // Fall through to the lexical paraphrase below.
      }
    }

    const phrase = this.paraphraseRawLine(trimmed);
    return `Line ${lineNumber + 1}: ${phrase}`;
  }

  /**
   * Deepest node whose type looks like a readable statement/expression.
   * Descends through statement/declaration wrappers but stops AT calls and
   * assignments so e.g. "console.log(word)" reads as the whole call, not
   * the bare argument "word".
   */
  private innermostLeafish(node: SyntaxNode): SyntaxNode {
    for (const child of node.namedChildren) {
      if (/call|assignment/.test(child.type)) {
        return child;
      }
      // defer/go_statement are leaf-ish statements with their own spoken
      // templates ("Defers Close on f", "Starts worker") — stop here
      // instead of descending into the inner call and losing the keyword.
      if (/defer|go_statement/.test(child.type)) {
        return child;
      }
      // Declarators carry the name AND value (C: init_declarator →
      // "Declares v, set to ...") — return them, don't descend into the
      // bare name inside.
      if (/declarator/.test(child.type)) {
        return child;
      }
      if (/statement|declaration|comment/.test(child.type)) {
        return this.innermostLeafish(child);
      }
    }
    return node;
  }

  /**
   * Pure lexical (no AST) paraphrase of a raw line. Used as a robust
   * fallback so a single line is never read as literal symbols.
   */
  private paraphraseRawLine(line: string): string {
    let s = line.trim();
    // Strip trailing semicolon / closing brace noise
    s = s.replace(/[;}\]]+\s*$/, '').trim();

    // const/let/var name = value  →  "declares name as..."
    const decl = /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)(?:\s*:\s*[^=]+?)?\s*=\s*(.+)$/.exec(s);
    if (decl) {
      const words = this.textToWords(decl[2]);
      return `Declares ${decl[1]}${words ? `, set to ${words}` : ''}`;
    }

    // return <value>  →  "returns ..."
    const ret = /^return\s+(.+)$/i.exec(s);
    if (ret) {
      const words = this.textToWords(ret[1]);
      return words ? `Returns ${words}` : 'Returns';
    }

    // identifier ( ... )  →  "calls identifier ..."
    const call = /^([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*$/.exec(s);
    if (call) {
      const hint = CALL_VERBS[Object.keys(CALL_VERBS).find((k) => call[1].toLowerCase().startsWith(k)) ?? ''];
      const argCount = call[2].trim() ? call[2].split(',').length : 0;
      return `Calls ${call[1]}${argCount ? ` with ${argCount} argument${argCount === 1 ? '' : 's'}` : ''}${hint ? ` to ${hint}` : ''}`;
    }

    // Function call statement  →  "calls ..."
    const callPrefix = /^([A-Za-z_$][\w$]*)\s*\(/.exec(s);
    if (callPrefix) {
      const hint = CALL_VERBS[Object.keys(CALL_VERBS).find((k) => callPrefix[1].toLowerCase().startsWith(k)) ?? ''];
      return `Calls ${callPrefix[1]}${hint ? ` to ${hint}` : ''}`;
    }

    // import ...  →  "imports ..."
    const imp = /^import\s+(.+)$/i.exec(s);
    if (imp) {
      const words = this.textToWords(imp[1]);
      return words ? `Imports ${words}` : 'Imports';
    }

    // Simple identifier reference / type name  →  plain words
    const words = this.textToWords(s);
    if (words && words.length <= 40) {
      return words;
    }

    return 'Something on this line';
  }

  /**
   * Discard the cached tree for a document. Used when the document changed
   * mid-parse so the next parse starts from a full re-parse rather than an
   * incremental edit applied to a stale tree.
   */
  invalidateDoc(uri: string): void {
    this.docCache.delete(uri);
  }

  /**
   * Total tree parses performed since construction (cache hits and
   * incremental re-parses are NOT counted — only full parses). Exposed
   * for tests and diagnostics so the caching/incremental engine can be
   * regression-tested (see src/test/ast-parser.test.ts).
   */
  get parseCount(): number {
    return this.parses;
  }

  /**
   * Release all parser resources.
   */
  dispose(): void {
    this.parsers.clear();
    this.docCache.clear();
    this.describeMemo.clear();
    this.initPromise = undefined;
    this.treeSitterInitialized = false;
    this.log('AST parser disposed');
  }
}

// Re-export for convenience
export { GRAMMAR_REGISTRY, grammarForLanguageId };
