import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import plugin from '@repometry/language-rust';
import { cases, compareClones, lines, parser, recovery, spans, tokenHash, grammarAsset } from './helpers/language.js';

const parse = parser(plugin, 'fixture.rs');

const clonesSource = lines(
  "fn score(value: i32) -> i32 {",
  "    // Representative lexical tokens.",
  "    let decimal = 31;",
  "    let hex = 0xaf;",
  "    let binary = 0b101;",
  "    let ratio = 1.3;",
  "    let mark = '/';",
  "    let string = \"first\";",
  "    let raw = r###\"second\"###;",
  "    let ready = true;",
  "    let empty = false;",
  "    let tuple = (decimal, hex, binary);",
  "    let amount = value + tuple.0;",
  "    if ready && !empty {",
  "        return amount + mark as i32;",
  "    }",
  "    0",
  "}",
);

test('Rust public manifest claims only Rust files and pins its grammar', async () => {
  assert.equal(plugin.id, 'language-rust');
  assert.deepEqual(plugin.tools, { 'tree-sitter-rust': '0.24.2+repometry.1' });
  const { syntax, ...language } = plugin.languages?.[0] ?? {};
  assert.equal(syntax?.nestedBlockComments, true);
  assert.deepEqual(language, {
    id: 'rust', label: 'Rust', color: '#dea584', include: ['**/*.rs'],
    measures: ['functions', 'cyclomaticComplexity', 'cognitiveComplexity', 'commentLines', 'codeLines',
      'checks', 'duplication', 'classes'],
  });
  assert.equal(hash('sha256', await readFile(grammarAsset('rust'))), '034b627e936b0e5ebe431e50ec8ea15241b92b99e3b7dc8fa97c5a4329b2981f');
});

cases('Rust', parse, [{
  name: 'accepts macro names that also name primitive types',
  source: lines(
    'macro_rules! str { () => { "" } }',
    '#[macro_export] macro_rules! u8 { () => { 0u8 } }',
    'fn primitive() { let _ = str!(); let _ = crate::u8!(); }',
    'fn ordinary() { let _: u8 = 0; println!("ok"); }',
  ),
  expect: {
    functions: 2,
    'cyclomaticFunctions:name,line,value': [['primitive', 3, 1], ['ordinary', 4, 1]],
    recovery: undefined,
  },
}, {
  name: 'counts declarations and qualifies methods without counting module and impl wrappers',
  source: lines(
    "mod sample {",
    "    struct Unit;",
    "    struct Pair(u8, u8);",
    "    enum Mode { One, Two }",
    "    union Data { x: u32, y: f32 }",
    "    trait Readable {",
    "        fn required(&self);",
    "        fn fallback(&self) -> bool { true }",
    "    }",
    "    impl Readable for Unit {",
    "        fn required(&self) {}",
    "    }",
    "    impl Unit {",
    "        fn next(&self, value: u8) -> u8 {",
    "            let add = |n| n + 1;",
    "            add(value)",
    "        }",
    "    }",
    "    type Alias = Unit;",
    "}",
  ),
  expect: {
    classes: 5, functions: 4,
    cyclomaticFunctions: [
      { name: 'sample.Readable.fallback', line: 8, column: 9, value: 1 },
      { name: 'sample.<Unit as Readable>.required', line: 11, column: 9, value: 1 },
      { name: 'sample.Unit.next', line: 14, column: 9, value: 1 },
      { line: 15, column: 23, value: 1 },
    ],
    'cognitiveFunctions:value': [0, 0, 0, 0],
    'function-parameters:anchor,value': [
      ['sample.Readable.fallback', 1], ['sample.<Unit as Readable>.required', 1],
      ['sample.Unit.next.(anonymous)', 1], ['sample.Unit.next', 2],
    ],
    recovery: undefined,
  },
}, {
  name: 'counts discarded closure parameters and tuple patterns once', source: 'fn f() { let _ = |_, x, (a, b), _: i32| x; }\n',
  expect: {
    'function-parameters': [['f.(anonymous)', 1, 1, 4], ['f', 1, 1, 0]],
    cyclomaticFunctions: [{ name: 'f', line: 1, column: 1, value: 1 }, { line: 1, column: 18, value: 1 }],
  },
}, {
  name: 'measures if chains, nesting, match guards, let-else and question-mark decisions',
  source: lines(
    "fn choose(a: bool, b: bool, c: bool) -> i32 {",
    "    if a && b {",
    "        return 1;",
    "    } else if c {",
    "        return 2;",
    "    } else {",
    "        0",
    "    }",
    "}",
    "",
    "fn loops_and_match(items: &[u8], mode: u8) -> u8 {",
    "    for item in items {",
    "        while *item > 0 { break; }",
    "    }",
    "    loop { break; }",
    "    match mode {",
    "        1 | 2 => 2,",
    "        x if x > 10 => x,",
    "        _ if mode == 0 => 0,",
    "        _ => 1,",
    "    }",
    "}",
    "",
    "fn conditions(left: Option<i32>, right: Option<i32>) -> Option<i32> {",
    "    let Some(a) = left else { return None; };",
    "    if let Some(b) = right && b > 0 && b < 10 {",
    "        return Some(a + b);",
    "    }",
    "    Some(right? + a)",
    "}",
  ),
  expect: {
    // if/else-if twice and one &&; three loops, two non-wildcard arms and two guards;
    // one let-else, one if, two let-chain && operators and one ?.
    'cyclomaticFunctions:name,value': [['choose', 4], ['loops_and_match', 8], ['conditions', 6]],
    'cognitiveFunctions:value': [4, 5, 1],
    'nested-control-flow': [['choose', 2, 8, 1], ['loops_and_match', 13, 13, 2], ['conditions', 26, 28, 1]],
    'boolean-logic': [['choose', 2, 2, 1]],
    'return-statements': [['choose', 1, 9, 2], ['loops_and_match', 11, 22, 0], ['conditions', 24, 30, 2]],
  },
}, {
  name: 'preserves Unicode code point columns, BOM, CRLF and nested block comments',
  source: '﻿// head\r\nfn café() { let _ = "😀"; fn naïve() {} }\r\n/* block\r\n /* nested */\r\n block */\r\n',
  expect: {
    lines: 5, commentLines: 4, codeLines: [2],
    cyclomaticFunctions: [
      { name: 'café', line: 2, column: 1, value: 1 },
      { name: 'café.naïve', line: 2, column: 26, value: 1 },
    ],
  },
}, {
  name: 'measures intact siblings while reporting an omitted scope',
  source: lines("macro_rules! example { () => {} }", "", "struct Unit;", "impl Unit {",
    "    fn affected(&self) { let value = ; }", "", "    fn neighbor(&self) -> bool { true }", "}"),
  expect: {
    classes: 1, functions: 1, cyclomaticFunctions: [{ name: 'Unit.neighbor', line: 7, column: 5, value: 1 }],
    recovery: { reason: 'Unexpected syntax', location: 'line 5, column 37', omitted: 1 },
  },
}, {
  name: 'accepts line-only recovery without fabricated structure or clones',
  source: '// head\nmacro_rules! example { () => {} }\nfn affected() { let value = ; }\n',
  expect: {
    lines: 3, codeLines: [2, 3], commentLines: 1,
    functions: undefined, classes: undefined, cyclomaticFunctions: undefined, cognitiveComplexity: undefined, clones: undefined,
    recovery: { reason: 'Unexpected syntax', location: 'line 3, column 28', omitted: 1 },
  },
},
{ name: 'rejects invalid UTF-8', source: Buffer.from([0xff]), rejects: { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' } },
]);

test('Rust fingerprints authored tokens, preserves operators and normalizes literal and identifier variants', async () => {
  const source = clonesSource;
  const end = source.length - 1;
  assert.deepEqual(spans((await parse(source)).clones!.candidates), [[0, end, 1, 18, 91, 17], [28, end, 1, 18, 82, 17]]);
  const { original } = await compareClones(parse, 'rust-tokens/v1', candidates => candidates.at(-1), {
    original: source,
    formatted: source.replace('let decimal', 'let /* formatting */  decimal'),
    renamed: source.replaceAll('value', 'input').replace('31', '8')
      .replace('0xaf', '12').replace("'/'", "'x'").replace('1.3', '8.2')
      .replace('"first"', 'r"changed"').replace('r###"second"###', '"😀"').replace('true', 'false'),
    operator: source.replace('value + tuple', 'value - tuple'),
  }, { exact: { formatted: true, renamed: false }, similar: { formatted: true, renamed: true, operator: false } });
  assert.equal(original.exact, tokenHash([
    '{', 'let decimal = 31 ;', 'let hex = 0xaf ;', 'let binary = 0b101 ;', 'let ratio = 1.3 ;',
    "let mark = '/' ;", 'let string = "first" ;', 'let raw = r###"second"### ;',
    'let ready = true ;', 'let empty = false ;', 'let tuple = ( decimal , hex , binary ) ;',
    'let amount = value + tuple . 0 ;', 'if ready && ! empty {', 'return amount + mark as i32 ;', '}', '0', '}',
  ]));
});

test('Rust keeps exact and normalized clone fingerprints for a clean method in a recovered file', async () => {
  const original = await parse(clonesSource);
  const prefix = 'fn affected() { let value = ; }\n';
  const partial = await parse(prefix + clonesSource);
  assert.equal(partial.functions, 1);
  assert.equal(recovery(partial)?.omitted, 1);
  assert.ok(partial.clones && original.clones);
  assert.deepEqual(partial.clones.candidates, original.clones.candidates.map(candidate => ({
    ...candidate,
    start: candidate.start + prefix.length, end: candidate.end + prefix.length,
    line: candidate.line + 1, endLine: candidate.endLine + 1,
  })));
});
