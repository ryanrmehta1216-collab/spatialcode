/**
 * SpatialCode Comprehensive Automated Test
 * ==========================================
 *
 * ⚠️  IMPORTANT: The GRAMMAR_REGISTRY below is DUPLICATED from
 *     src/ast-parser.ts, and the DEFAULT_CONFIG mirrors the engine's
 *     defaults in src/webview/audio-engine.ts. If you modify either,
 *     update this test file too!
 *
 * NOTE: This is a standalone, dependency-free logic check, NOT part of
 * `npm test` (the mocha suites in src/test/ are authoritative). It exists
 * so core logic can be verified with zero tooling: `node test-fixtures/spatialcode-test.mjs`.
 *
 * This standalone test validates all core logic WITHOUT needing VS Code
 * or web-tree-sitter WASM. It tests:
 *   1. Grammar registry integrity (all 8 languages)
 *   2. Language ID mapping correctness
 *   3. Scope node detection logic
 *   4. Audio frequency/pan/waveform calculations
 *   5. Depth calculation algorithm
 *   6. Edge cases (unsupported languages, empty input)
 *
 * Run: node test-fixtures/spatialcode-test.mjs
 */

// ── Helper: assert with descriptive messages ────────────────────────────
let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`  ✘ FAIL: ${message}`);
  }
}

function assertEq(actual, expected, message) {
  if (actual === expected) {
    passed++;
  } else {
    failed++;
    console.error(`  ✘ FAIL: ${message}`);
    console.error(`       Expected: ${JSON.stringify(expected)}`);
    console.error(`       Actual:   ${JSON.stringify(actual)}`);
  }
}

function assertDeepEq(actual, expected, message) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a === b) {
    passed++;
  } else {
    failed++;
    console.error(`  ✘ FAIL: ${message}`);
    console.error(`       Expected: ${b}`);
    console.error(`       Actual:   ${a}`);
  }
}

// ═══════════════════════════════════════════════════════════════════════
//  1. Grammar Registry Test (duplicates the GRAMMAR_REGISTRY logic)
// ═══════════════════════════════════════════════════════════════════════

console.log('\n📋 1. Grammar Registry Integrity');

const GRAMMAR_REGISTRY = [
  // ── Python ──
  {
    id: 'python',
    wasmFile: 'tree-sitter-python.wasm',
    label: 'Python',
    vscodeLanguageIds: ['python'],
    scopeNodes: [
      'module', 'function_definition', 'class_definition', 'if_statement',
      'for_statement', 'while_statement', 'with_statement', 'try_statement',
      'except_clause', 'finally_clause', 'else_clause', 'elif_clause',
      'list_comprehension', 'dictionary_comprehension', 'set_comprehension',
      'generator_expression', 'lambda',
    ],
  },
  // ── C-family ──
  {
    id: 'c',
    wasmFile: 'tree-sitter-c.wasm',
    label: 'C',
    vscodeLanguageIds: ['c', 'cpp'],
    scopeNodes: [
      'translation_unit', 'function_definition', 'compound_statement',
      'if_statement', 'for_statement', 'while_statement', 'do_statement',
      'switch_statement', 'case_statement', 'else_clause',
      'struct_specifier', 'union_specifier', 'enum_specifier',
    ],
  },
  // ── JavaScript ──
  {
    id: 'javascript',
    wasmFile: 'tree-sitter-javascript.wasm',
    label: 'JavaScript',
    vscodeLanguageIds: ['javascript'],
    scopeNodes: [
      'program', 'function_declaration', 'function_expression', 'arrow_function',
      'generator_function_declaration', 'generator_function_expression',
      'class_declaration', 'class_expression', 'method_definition', 'method_signature',
      'if_statement', 'for_statement', 'for_in_statement', 'for_of_statement',
      'while_statement', 'do_statement', 'switch_statement', 'try_statement',
      'catch_clause', 'finally_clause', 'else_clause', 'block', 'switch_case',
      'export_statement',
    ],
  },
  // ── TypeScript ──
  {
    id: 'typescript',
    wasmFile: 'tree-sitter-typescript.wasm',
    label: 'TypeScript',
    vscodeLanguageIds: ['typescript'],
    scopeNodes: [
      'program', 'function_declaration', 'function_expression', 'arrow_function',
      'generator_function_declaration', 'class_declaration', 'class_expression',
      'method_definition', 'method_signature', 'interface_declaration',
      'type_alias_declaration', 'enum_declaration', 'module', 'namespace_definition',
      'if_statement', 'for_statement', 'for_in_statement', 'for_of_statement',
      'while_statement', 'do_statement', 'switch_statement', 'try_statement',
      'catch_clause', 'finally_clause', 'else_clause', 'block', 'switch_case',
      'export_statement', 'abstract_class_declaration',
    ],
  },
  // ── TSX ──
  {
    id: 'tsx',
    wasmFile: 'tree-sitter-tsx.wasm',
    label: 'TSX',
    vscodeLanguageIds: ['typescriptreact'],
    scopeNodes: [
      'program', 'function_declaration', 'function_expression', 'arrow_function',
      'generator_function_declaration', 'class_declaration', 'class_expression',
      'method_definition', 'method_signature', 'interface_declaration',
      'type_alias_declaration', 'enum_declaration', 'module', 'namespace_definition',
      'if_statement', 'for_statement', 'for_in_statement', 'for_of_statement',
      'while_statement', 'do_statement', 'switch_statement', 'try_statement',
      'catch_clause', 'finally_clause', 'else_clause', 'block', 'switch_case',
      'export_statement', 'abstract_class_declaration',
      'jsx_element', 'jsx_self_closing_element', 'jsx_expression',
    ],
  },
  // ── Go ──
  {
    id: 'go',
    wasmFile: 'tree-sitter-go.wasm',
    label: 'Go',
    vscodeLanguageIds: ['go'],
    scopeNodes: [
      'source_file', 'function_declaration', 'method_declaration',
      'if_statement', 'for_statement', 'expression_switch_statement',
      'type_switch_statement', 'select_statement', 'block', 'case_clause',
      'communication_case', 'func_literal',
    ],
  },
  // ── Rust ──
  {
    id: 'rust',
    wasmFile: 'tree-sitter-rust.wasm',
    label: 'Rust',
    vscodeLanguageIds: ['rust'],
    scopeNodes: [
      'source_file', 'function_item', 'impl_item', 'trait_item', 'mod_item',
      'if_expression', 'for_expression', 'while_expression', 'loop_expression',
      'match_expression', 'match_arm', 'block', 'unsafe_block',
      'enum_item', 'struct_item', 'union_item', 'macro_rules_definition',
    ],
  },
  // ── Ruby ──
  {
    id: 'ruby',
    wasmFile: 'tree-sitter-ruby.wasm',
    label: 'Ruby',
    vscodeLanguageIds: ['ruby'],
    scopeNodes: [
      'program', 'class', 'module', 'method', 'singleton_method',
      'if', 'unless', 'for', 'while', 'until', 'do_block', 'block',
      'begin', 'case', 'when', 'rescue', 'ensure', 'elsif', 'else',
    ],
  },
];

// Build language → grammar map
const LANGUAGE_ID_TO_GRAMMAR = new Map();
for (const grammar of GRAMMAR_REGISTRY) {
  for (const langId of grammar.vscodeLanguageIds) {
    LANGUAGE_ID_TO_GRAMMAR.set(langId, grammar);
  }
}

// ── Test grammar count ──
assertEq(GRAMMAR_REGISTRY.length, 8, 'Should have exactly 8 grammar definitions');

// ── Test each grammar has required fields ──
for (const g of GRAMMAR_REGISTRY) {
  assert(typeof g.id === 'string' && g.id.length > 0, `Grammar ${g.id}: has id`);
  assert(typeof g.wasmFile === 'string' && g.wasmFile.endsWith('.wasm'), `Grammar ${g.id}: has .wasm file`);
  assert(typeof g.label === 'string' && g.label.length > 0, `Grammar ${g.id}: has label`);
  assert(Array.isArray(g.vscodeLanguageIds) && g.vscodeLanguageIds.length >= 1, `Grammar ${g.id}: has language IDs`);
  assert(Array.isArray(g.scopeNodes) && g.scopeNodes.length >= 10, `Grammar ${g.id}: has >= 10 scope nodes`);
}

// ── Test no duplicate grammar IDs ──
const ids = GRAMMAR_REGISTRY.map(g => g.id);
assertEq(new Set(ids).size, ids.length, 'No duplicate grammar IDs');

// ── Test no duplicate scope nodes within each grammar ──
for (const g of GRAMMAR_REGISTRY) {
  assertEq(new Set(g.scopeNodes).size, g.scopeNodes.length, `Grammar ${g.id}: no duplicate scope nodes`);
}

console.log(`  Grammar tests: ${GRAMMAR_REGISTRY.length} definitions valid`);

// ═══════════════════════════════════════════════════════════════════════
//  2. Language ID Mapping Test
// ═══════════════════════════════════════════════════════════════════════

console.log('\n🗺️  2. Language ID Mapping');

const SUPPORTED_LANGUAGE_IDS = new Set(LANGUAGE_ID_TO_GRAMMAR.keys());

// Test mappings exist
const TEST_LANGUAGES = ['python', 'c', 'cpp', 'javascript', 'typescript',
                        'typescriptreact', 'go', 'rust', 'ruby'];

for (const langId of TEST_LANGUAGES) {
  assert(SUPPORTED_LANGUAGE_IDS.has(langId), `Language '${langId}' is supported`);
}

// Languages deliberately NOT supported: the C grammar cannot parse them,
// so claiming them would be a broken promise (see the registry comment).
const REJECTED_BY_DESIGN = ['csharp', 'objective-c'];
for (const langId of REJECTED_BY_DESIGN) {
  assert(!SUPPORTED_LANGUAGE_IDS.has(langId), `Language '${langId}' is NOT supported by design`);
}

// Test unsupported languages return null
const UNSUPPORTED = ['html', 'css', 'java', 'php', 'perl', 'swift', 'kotlin',
                     'markdown', 'json', 'xml', 'yaml'];
for (const langId of UNSUPPORTED) {
  const grammar = LANGUAGE_ID_TO_GRAMMAR.get(langId);
  assert(!grammar, `Language '${langId}' is NOT supported`);
}

// Test each language ID maps to the correct grammar
function grammarForLanguageId(languageId) {
  return LANGUAGE_ID_TO_GRAMMAR.get(languageId) ?? null;
}

assertEq(grammarForLanguageId('python').id, 'python', 'python → python grammar');
assertEq(grammarForLanguageId('c').id, 'c', 'c → c grammar');
assertEq(grammarForLanguageId('cpp').id, 'c', 'cpp → c grammar');
assertEq(grammarForLanguageId('csharp'), null, 'csharp → null (not supported by design)');
assertEq(grammarForLanguageId('javascript').id, 'javascript', 'javascript → javascript grammar');
assertEq(grammarForLanguageId('typescript').id, 'typescript', 'typescript → typescript grammar');
assertEq(grammarForLanguageId('typescriptreact').id, 'tsx', 'typescriptreact → tsx grammar');
assertEq(grammarForLanguageId('go').id, 'go', 'go → go grammar');
assertEq(grammarForLanguageId('rust').id, 'rust', 'rust → rust grammar');
assertEq(grammarForLanguageId('ruby').id, 'ruby', 'ruby → ruby grammar');
assertEq(grammarForLanguageId('objective-c'), null, 'objective-c → null (not supported by design)');
assertEq(grammarForLanguageId('nonexistent'), null, 'Unknown language → null');

console.log(`  Mapping tests: ${TEST_LANGUAGES.length} supported, ${UNSUPPORTED.length} correctly rejected`);

// ═══════════════════════════════════════════════════════════════════════
//  3. Scope Depth Calculation Algorithm
// ═══════════════════════════════════════════════════════════════════════

console.log('\n🔍 3. Scope Depth Algorithm');

/**
 * Simulates the parseAtCursor depth calculation.
 * Given a chain of node types (from innermost to root),
 * counts how many are in the grammar's scope nodes.
 */
function calculateDepth(nodeTypes, grammar) {
  const scopeSet = new Set(grammar.scopeNodes);
  let depth = 0;
  for (const type of nodeTypes) {
    if (scopeSet.has(type)) {
      depth++;
    }
  }
  // Subtract root scope for 0-based depth
  return Math.max(0, depth - 1);
}

const pythonGrammar = grammarForLanguageId('python');
const jsGrammar = grammarForLanguageId('javascript');
const rustGrammar = grammarForLanguageId('rust');

// Top-level code: just the root module
assertEq(calculateDepth(['module'], pythonGrammar), 0, 'Python: top-level (module only) = depth 0');

// One level deep: module → function_definition
assertEq(calculateDepth(['function_definition', 'module'], pythonGrammar), 1, 'Python: inside function = depth 1');

// Two levels: module → function_definition → if_statement
assertEq(calculateDepth(['if_statement', 'function_definition', 'module'], pythonGrammar), 2, 'Python: inside if inside function = depth 2');

// Three levels: module → function_definition → for_statement → with_statement  
assertEq(calculateDepth(['with_statement', 'for_statement', 'function_definition', 'module'], pythonGrammar), 3, 'Python: 3 levels deep = depth 3');

// Four levels deep
assertEq(calculateDepth(['call', 'if_statement', 'for_statement', 'function_definition', 'module'], pythonGrammar), 3, 'Python: non-scope nodes ignored');

// Non-scope node at deepest level should not count
assertEq(calculateDepth(['identifier', 'module'], pythonGrammar), 0, 'Python: non-scope node (identifier) ignored');

// JavaScript: program → function_declaration → if_statement → block
assertEq(calculateDepth(['block', 'if_statement', 'function_declaration', 'program'], jsGrammar), 3, 'JS: 3 levels');

// JavaScript: program → class_declaration → method_definition → for_statement → block
assertEq(calculateDepth(['block', 'for_statement', 'method_definition', 'class_declaration', 'program'], jsGrammar), 4, 'JS: 4 levels inside class method for-loop');

// Rust: source_file → impl_item → function_item → if_expression → block
assertEq(calculateDepth(['block', 'if_expression', 'function_item', 'impl_item', 'source_file'], rustGrammar), 4, 'Rust: 4 levels in impl method');

// Edge case: empty node list
assertEq(calculateDepth([], pythonGrammar), 0, 'Empty node list = 0');

console.log('  Depth algorithm: all edge cases passed');

// ═══════════════════════════════════════════════════════════════════════
//  4. Audio Engine Calculations
// ═══════════════════════════════════════════════════════════════════════

console.log('\n🎵 4. Audio Engine Calculations');

const DEFAULT_CONFIG = {
  baseFrequency: 880,
  frequencyDropPerLevel: 150,
  minFrequency: 220,
  panXPerLevel: 1.5,
  maxPanX: 6.0,
  cueDuration: 0.15,
  attackTime: 0.02,
  volume: 0.5,
  enabled: true,
};

function frequencyForDepth(depth) {
  const freq = DEFAULT_CONFIG.baseFrequency - depth * DEFAULT_CONFIG.frequencyDropPerLevel;
  return Math.max(DEFAULT_CONFIG.minFrequency, freq);
}

function panXForDepth(depth) {
  const x = depth * DEFAULT_CONFIG.panXPerLevel;
  return Math.min(DEFAULT_CONFIG.maxPanX, x);
}

function waveformForDepth(depth) {
  if (depth <= 1) return 'sine';
  if (depth <= 3) return 'triangle';
  return 'sawtooth';
}

// Frequency tests
assertEq(frequencyForDepth(0), 880, 'Depth 0: 880 Hz (A5)');
assertEq(frequencyForDepth(1), 730, 'Depth 1: 730 Hz');
assertEq(frequencyForDepth(2), 580, 'Depth 2: 580 Hz');
assertEq(frequencyForDepth(3), 430, 'Depth 3: 430 Hz');
assertEq(frequencyForDepth(4), 280, 'Depth 4: 280 Hz');
assertEq(frequencyForDepth(5), 220, 'Depth 5: min 220 Hz (clamped)');
assertEq(frequencyForDepth(10), 220, 'Depth 10: min 220 Hz (clamped)');

// Pan tests
assertEq(panXForDepth(0), 0, 'Depth 0: center (x=0)');
assertEq(panXForDepth(1), 1.5, 'Depth 1: x=1.5');
assertEq(panXForDepth(2), 3.0, 'Depth 2: x=3.0');
assertEq(panXForDepth(3), 4.5, 'Depth 3: x=4.5');
assertEq(panXForDepth(4), 6.0, 'Depth 4: x=6.0 (max)');
assertEq(panXForDepth(10), 6.0, 'Depth 10: x=6.0 (max)');

// Waveform tests
assertEq(waveformForDepth(0), 'sine', 'Depth 0: sine');
assertEq(waveformForDepth(1), 'sine', 'Depth 1: sine');
assertEq(waveformForDepth(2), 'triangle', 'Depth 2: triangle');
assertEq(waveformForDepth(3), 'triangle', 'Depth 3: triangle');
assertEq(waveformForDepth(4), 'sawtooth', 'Depth 4: sawtooth');
assertEq(waveformForDepth(5), 'sawtooth', 'Depth 5: sawtooth');

console.log('  Audio calculations: all values correct');

// ═══════════════════════════════════════════════════════════════════════
//  5. Text Normalization
// ═══════════════════════════════════════════════════════════════════════

console.log('\n📝 5. Text Normalization');

function normalizeText(text) {
  return text.replace(/\r\n/g, '\n');
}

assertEq(normalizeText('hello\r\nworld'), 'hello\nworld', 'Windows CRLF → LF');
assertEq(normalizeText('hello\nworld'), 'hello\nworld', 'Unix LF unchanged');
assertEq(normalizeText('hello\r\nworld\r\nfoo'), 'hello\nworld\nfoo', 'Multiple CRLF');
assertEq(normalizeText(''), '', 'Empty string');
assertEq(normalizeText('no newlines'), 'no newlines', 'No newlines');

console.log('  Normalization: all edge cases passed');

// ═══════════════════════════════════════════════════════════════════════
//  6. Configuration defaults
// ═══════════════════════════════════════════════════════════════════════

console.log('\n⚙️  6. Configuration Defaults');

assertEq(DEFAULT_CONFIG.volume, 0.5, 'Default volume: 50%');
assertEq(DEFAULT_CONFIG.cueDuration, 0.15, 'Default cue: 150ms');
assertEq(DEFAULT_CONFIG.attackTime, 0.02, 'Default attack: 20ms');
assertEq(DEFAULT_CONFIG.enabled, true, 'Default: enabled');
assert(DEFAULT_CONFIG.baseFrequency >= DEFAULT_CONFIG.minFrequency, 'Base frequency >= min frequency');
assert(DEFAULT_CONFIG.panXPerLevel > 0, 'Pan spread > 0');

console.log('  Config defaults: valid');

// ═══════════════════════════════════════════════════════════════════════
//  RESULTS
// ═══════════════════════════════════════════════════════════════════════

console.log('\n' + '='.repeat(50));
console.log(`📊 RESULTS: ${passed} passed, ${failed} failed, ${passed + failed} total`);
console.log('='.repeat(50));

if (failed > 0) {
  console.error('\n❌ Some tests FAILED — review errors above');
  process.exit(1);
} else {
  console.log('\n✅ ALL TESTS PASSED — core logic is correct!\n');
}
