import assert from 'node:assert/strict';
import { test } from 'node:test';
import plugin from '@repometry/language-zig';
import { cases, compareClones, expectManifest, lines, parser, recovery, spans, tokenHash, grammarAsset } from './helpers/language.js';

const parse = parser(plugin, 'fixture.zig');

const clones = lines(
  "fn score(value: i32) i32 {",
  "    // This comment is outside the fingerprints.",
  "    const dec = 31;",
  "    const hex = 0xaf;",
  "    const binary = 0b101;",
  "    const mark = '/';",
  "    const ratio = 1.3;",
  "    const text = \"first\";",
  "    const active = true;",
  "    const base = value + dec + hex + binary;",
  "    const content = text.len;",
  "    _ = ratio;",
  "    if (active and content != 0) {",
  "        return base + mark;",
  "    }",
  "    return 0;",
  "}",
);

test('Zig advertises .zig and vendors the exact upstream WASM', async () => {
  await expectManifest(plugin, { id: 'language-zig', tools: { '@tree-sitter-grammars/tree-sitter-zig': '1.1.2' },
    languages: [['zig', ['**/*.zig']]], asset: grammarAsset('zig'), sha256: '54b3b83dd9c62da5815f06132bc3fc914d9dcc780370b32416446a0b7969e8c6' });
});

cases('Zig', parse, [{
  name: 'leaves build.zig.zon outside', source: '.{ .name = "sample" }', path: 'build.zig.zon', rejects: /No grammar for build\.zig\.zon/,
}, {
  name: 'counts explicit containers, bodyful functions and written or anonymous tests',
  source: lines(
    "const Worker = struct {",
    "    pub fn execute(value: u8) u8 { return value + 1; }",
    "    const Mode = enum { active, idle };",
    "    test \"applies\" { _ = execute(1); }",
    "};",
    "const Choice = union(enum) { a: u8, b: void };",
    "const Ref = opaque { const marker = 1; };",
    "extern fn injected() void;",
    "fn worker() void {}",
    "test { _ = Worker.execute(2); }",
  ),
  expect: {
    recovery: undefined, functions: 4, classes: 4,
    cyclomaticFunctions: [
      { name: 'Worker.execute', line: 2, column: 5, value: 1 },
      { name: 'Worker.test "applies"', line: 4, column: 5, value: 1 },
      { name: 'worker', line: 9, column: 1, value: 1 },
      { line: 10, column: 1, value: 1 },
    ],
    'function-parameters:anchor,value': [['Worker.execute', 1], ['Worker.test "applies"', 0], ['worker', 0], ['(anonymous)', 0]],
    'return-statements:anchor,value': [['Worker.execute', 1], ['Worker.test "applies"', 0], ['worker', 0], ['(anonymous)', 0]],
  },
}, {
  name: 'counts authored conditional alternatives, loop and switch decisions, and error flow',
  source: lines(
    "fn choose(a: bool, b: bool, c: bool) i32 {",
    "    if (a and b) {",
    "        return 1;",
    "    } else if (c) {",
    "        return 2;",
    "    } else {",
    "        return 0;",
    "    }",
    "}",
    "",
    "fn inlineChoice(a: bool, b: bool) i32 {",
    "    const value: i32 = if (a) 1 else if (b) 2 else 0;",
    "    return value;",
    "}",
    "",
    "fn loopsAndSwitch(items: []const u8, mode: u8) u8 {",
    "    outer: for (items) |item| {",
    "        while (item > 0) {",
    "            break :outer;",
    "        }",
    "    }",
    "    return switch (mode) {",
    "        1, 2 => 2,",
    "        3...5 => 3,",
    "        else => 0,",
    "    };",
    "}",
    "",
    "extern fn load() anyerror!u8;",
    "fn errors(value: ?u8) anyerror!u8 {",
    "    const picked = value orelse 0;",
    "    const other = try load();",
    "    return load() catch (picked + other);",
    "}",
    "",
    "fn valueBreak(items: []const u8) u8 {",
    "    return for (items) |item| { break item; } else 0;",
    "}",
  ),
  expect: {
    recovery: undefined,
    // The else-if chains do not nest. The final else adds a cognitive point in each chain.
    // Both non-default prongs of loopsAndSwitch add one point, including the grouped prong.
    // The error fixture branches through orelse, try and catch, with cognitive cost from catch.
    'cyclomaticFunctions:name,value': [['choose', 4], ['inlineChoice', 3], ['loopsAndSwitch', 5], ['errors', 4], ['valueBreak', 2]],
    'cognitiveFunctions:value': [4, 3, 5, 1, 1],
    'nested-control-flow:anchor,value': [['choose', 1], ['inlineChoice', 1], ['loopsAndSwitch', 2], ['errors', 1], ['valueBreak', 1]],
    'boolean-logic:anchor,value': [['choose', 1]],
    'function-parameters:anchor,value': [['choose', 3], ['inlineChoice', 2], ['loopsAndSwitch', 2], ['errors', 1], ['valueBreak', 1]],
    'return-statements:anchor,value': [['choose', 3], ['inlineChoice', 1], ['loopsAndSwitch', 1], ['errors', 1], ['valueBreak', 1]],
  },
}, {
  name: 'uses physical line facts and codepoint columns in CRLF source',
  source: '// head\r\nconst Holder = struct { const text = "😀"; fn inner() void {} };\r\n/// tail\r\n',
  expect: { lines: 3, commentLines: 2, codeLines: [2], cyclomaticFunctions: [{ name: 'Holder.inner', line: 2, column: 43, value: 1 }] },
}, {
  name: 'recovers an intact sibling from a valid empty-container placeholder', source: 'const Empty = struct {};\nfn neighbor() void {}\n',
  expect: {
    recovery: { omitted: 1, reason: 'Unexpected syntax', location: 'line 1, column 23' },
    classes: 0, cyclomaticFunctions: [{ name: 'neighbor', line: 2, column: 1, value: 1 }], codeLines: [1, 2],
  },
}, {
  name: 'keeps only line facts when the placeholder affects the only recognized declaration',
  source: '//! Module docs\nconst Empty = opaque {};\n',
  expect: { recovery: { omitted: 1, reason: 'Unexpected syntax', location: 'line 2, column 23' } },
  then: facts => assert.deepEqual(Object.fromEntries(Object.entries(facts)), {
    path: 'fixture.zig', lines: 2, codeLines: [2], commentLines: 1,
  }),
},
{ name: 'rejects invalid UTF-8 before recovery', source: Uint8Array.of(0xff), rejects: /encoded data|UTF-8/i },
]);

test('Zig pins clone spans and exact token hash, ignoring comments and normalizing identifiers and literals', async () => {
  assert.deepEqual(spans((await parse(clones)).clones!.candidates), [[0, 414, 1, 17, 85, 16], [25, 414, 1, 17, 77, 16]]);
  const { original } = await compareClones(parse, 'zig-tokens/v1', candidates => candidates[1], {
    original: clones,
    formatted: clones.replace('const dec', 'const   dec').replace('This comment', 'Reworded comment'),
    renamed: clones.replaceAll('value', 'input').replaceAll('ratio', 'rate')
      .replace('31', '82').replace('0xaf', '0xee').replace('0b101', '0b110')
      .replace("'/'", "'?'").replace('1.3', '2.7').replace('"first"', '"second"').replace('true', 'false'),
    operator: clones.replace('base + mark', 'base - mark'),
  }, { exact: { formatted: true, renamed: false }, similar: { formatted: true, renamed: true, operator: false } });
  assert.equal(original.exact, tokenHash([
    '{', 'const dec = 31 ;', 'const hex = 0xaf ;', 'const binary = 0b101 ;', "const mark = '/' ;",
    'const ratio = 1.3 ;', 'const text = "first" ;', 'const active = true ;',
    'const base = value + dec + hex + binary ;', 'const content = text . len ;', '_ = ratio ;',
    'if ( active and content != 0 ) {', 'return base + mark ;', '}', 'return 0 ;', '}',
  ]));
});
