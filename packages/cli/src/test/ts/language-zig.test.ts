import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { codeStructure } from '@repometry/core';
import type { CodeStructure } from '@repometry/core';
import { recoveredSyntax } from '@repometry/core/internal/model/code-structure.js';
import type { RecoveryDetails, StructuralCheck } from '@repometry/core/internal/model/code-structure.js';
import plugin, { zig } from '@repometry/language-zig';

const scopes = [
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
  "",
].join('\n');

const control = [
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
  "",
].join('\n');

const clones = [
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
  "",
].join('\n');

const [operation] = plugin.create().operations;
assert.ok(operation);

async function parse(source: string | Uint8Array, path = 'fixture.zig'): Promise<CodeStructure> {
  const bytes = typeof source === 'string' ? Buffer.from(source) : source;
  const facts = await operation!.execute({
    read: <T>(port: string) => {
      assert.equal(port, 'file');
      return { path, bytes } as T;
    },
  });
  assert.ok(codeStructure.accepts(facts));
  return facts;
}

function recovery(facts: CodeStructure): RecoveryDetails | undefined {
  return (facts as CodeStructure & { [recoveredSyntax]?: RecoveryDetails })[recoveredSyntax];
}

function observations(facts: CodeStructure, check: StructuralCheck) {
  return (facts.observations ?? []).filter(row => row.check === check)
    .map(({ anchor, value }) => [anchor, value]);
}

test('advertises .zig and vendors the exact upstream WASM', async () => {
  assert.equal(plugin.id, 'language-zig');
  assert.deepEqual(plugin.tools, { '@tree-sitter-grammars/tree-sitter-zig': '1.1.2' });
  assert.deepEqual(plugin.languages?.[0]?.include, ['**/*.zig']);
  assert.equal(hash('sha256', await readFile(zig.asset)), '54b3b83dd9c62da5815f06132bc3fc914d9dcc780370b32416446a0b7969e8c6');
  await assert.rejects(parse('.{ .name = "sample" }', 'build.zig.zon'), /No grammar for build\.zig\.zon/);
});

test('counts explicit containers, bodyful functions and written or anonymous tests', async () => {
  const facts = await parse(scopes);
  assert.equal(recovery(facts), undefined);
  assert.equal(facts.functions, 4);
  assert.equal(facts.classes, 4);
  assert.deepEqual(facts.cyclomaticFunctions, [
    { name: 'Worker.execute', line: 2, column: 5, value: 1 },
    { name: 'Worker.test "applies"', line: 4, column: 5, value: 1 },
    { name: 'worker', line: 9, column: 1, value: 1 },
    { line: 10, column: 1, value: 1 },
  ]);
  assert.deepEqual(observations(facts, 'function-parameters'), [
    ['Worker.execute', 1], ['Worker.test "applies"', 0], ['worker', 0], ['(anonymous)', 0],
  ]);
  assert.deepEqual(observations(facts, 'return-statements'), [
    ['Worker.execute', 1], ['Worker.test "applies"', 0], ['worker', 0], ['(anonymous)', 0],
  ]);
});

test('counts authored conditional alternatives, loop and switch decisions, and error flow', async () => {
  const facts = await parse(control);
  assert.equal(recovery(facts), undefined);
  // The else-if chains do not nest. The final else adds a cognitive point in each chain.
  // Both non-default prongs of loopsAndSwitch add one point, including the grouped prong.
  // The error fixture branches through orelse, try and catch, with cognitive cost from catch.
  assert.deepEqual(facts.cyclomaticFunctions?.map(({ name, value }) => [name, value]), [
    ['choose', 4], ['inlineChoice', 3], ['loopsAndSwitch', 5], ['errors', 4], ['valueBreak', 2],
  ]);
  assert.deepEqual(facts.cognitiveFunctions?.map(row => row.value), [4, 3, 5, 1, 1]);
  assert.deepEqual(observations(facts, 'nested-control-flow'), [
    ['choose', 1], ['inlineChoice', 1], ['loopsAndSwitch', 2], ['errors', 1], ['valueBreak', 1],
  ]);
  assert.deepEqual(observations(facts, 'boolean-logic'), [['choose', 1]]);
  assert.deepEqual(observations(facts, 'function-parameters'), [
    ['choose', 3], ['inlineChoice', 2], ['loopsAndSwitch', 2], ['errors', 1], ['valueBreak', 1],
  ]);
  assert.deepEqual(observations(facts, 'return-statements'), [
    ['choose', 3], ['inlineChoice', 1], ['loopsAndSwitch', 1], ['errors', 1], ['valueBreak', 1],
  ]);
});

test('uses physical line facts and codepoint columns in CRLF source', async () => {
  const source = '// head\r\nconst Holder = struct { const text = "😀"; fn inner() void {} };\r\n/// tail\r\n';
  const facts = await parse(source);
  assert.equal(facts.lines, 3);
  assert.equal(facts.commentLines, 2);
  assert.deepEqual(facts.codeLines, [2]);
  assert.deepEqual(facts.cyclomaticFunctions, [{ name: 'Holder.inner', line: 2, column: 43, value: 1 }]);
});

test('pins clone spans and exact token hash, ignoring comments and normalizing identifiers and literals', async () => {
  const facts = await parse(clones);
  assert.ok(facts.clones);
  assert.equal(facts.clones.scheme, 'zig-tokens/v1');
  assert.deepEqual(facts.clones.candidates.map(({ start, end, line, endLine, nodes, codeLines }) => [
    start, end, line, endLine, nodes, codeLines,
  ]), [[0, 414, 1, 17, 85, 16], [25, 414, 1, 17, 77, 16]]);
  const tokens = [
    '{', 'const dec = 31 ;', 'const hex = 0xaf ;', 'const binary = 0b101 ;', "const mark = '/' ;",
    'const ratio = 1.3 ;', 'const text = "first" ;', 'const active = true ;',
    'const base = value + dec + hex + binary ;', 'const content = text . len ;', '_ = ratio ;',
    'if ( active and content != 0 ) {', 'return base + mark ;', '}', 'return 0 ;', '}',
  ].flatMap(line => line.split(' '));
  const original = facts.clones.candidates[1];
  assert.ok(original);
  assert.equal(original.exact, hash('sha256', tokens.map(token => token.length + ':' + token).join(''), 'base64url'));

  const body = async (source: string) => {
    const candidate = (await parse(source)).clones?.candidates[1];
    assert.ok(candidate);
    return candidate;
  };
  const formatted = await body(clones.replace('const dec', 'const   dec').replace('This comment', 'Reworded comment'));
  assert.deepEqual([formatted.exact, formatted.similar], [original.exact, original.similar]);
  const renamed = await body(clones.replaceAll('value', 'input').replaceAll('ratio', 'rate')
    .replace('31', '82').replace('0xaf', '0xee').replace('0b101', '0b110')
    .replace("'/'", "'?'").replace('1.3', '2.7').replace('"first"', '"second"').replace('true', 'false'));
  assert.notEqual(renamed.exact, original.exact);
  assert.equal(renamed.similar, original.similar);
  assert.notEqual((await body(clones.replace('base + mark', 'base - mark'))).similar, original.similar);
});

test('recovers an intact sibling from a valid empty-container placeholder', async () => {
  const facts = await parse('const Empty = struct {};\nfn neighbor() void {}\n');
  assert.deepEqual(recovery(facts), { omitted: 1, reason: 'Unexpected syntax', location: 'line 1, column 23' });
  assert.equal(facts.classes, 0);
  assert.deepEqual(facts.cyclomaticFunctions, [{ name: 'neighbor', line: 2, column: 1, value: 1 }]);
  assert.deepEqual(facts.codeLines, [1, 2]);
});

test('keeps only line facts when the placeholder affects the only recognized declaration', async () => {
  const facts = await parse('//! Module docs\nconst Empty = opaque {};\n');
  assert.deepEqual(recovery(facts), { omitted: 1, reason: 'Unexpected syntax', location: 'line 2, column 23' });
  assert.deepEqual(Object.fromEntries(Object.entries(facts)), {
    path: 'fixture.zig', lines: 2, codeLines: [2], commentLines: 1,
  });
});

test('rejects invalid UTF-8 before recovery', async () => {
  await assert.rejects(parse(Uint8Array.of(0xff)), /encoded data|UTF-8/i);
});
