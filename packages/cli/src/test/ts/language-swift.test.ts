import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Candidate } from '@repometry/core';
import plugin from '@repometry/language-swift';
import { cases, compareClones, expectManifest, lines, parser, spans, tokenHash, grammarAsset } from './helpers/language.js';

const parse = parser(plugin, 'fixture.swift');

const clonesSource = lines(
  "func score(_ value: Int) -> Int {",
  "    // Representative lexical tokens.",
  "    let decimal = 31",
  "    let hex = 0xaf",
  "    let binary = 0b101",
  "    let ratio = 1.3",
  "    let string = \"first\"",
  "    let raw = ####\"second\"####",
  "    let ready = true",
  "    let empty = false",
  "    let tuple = (decimal, hex, binary)",
  "    let amount = value + tuple.0",
  "    if ready && !empty {",
  "        return amount + Int(ratio) + string.count + raw.count",
  "    }",
  "    return 0",
  "}",
);

test('Swift claims only Swift and pins the exact upstream grammar', async () => {
  await expectManifest(plugin, { id: 'language-swift', tools: { 'tree-sitter-swift': '0.7.4+git.1522fed' }, languages: [['swift', ['**/*.swift']]],
    asset: grammarAsset('swift'), sha256: '5c5821168236840501b2656eb2d5d725f11e50c5d4b240fad8ad62fb39e4432d' });
});

cases('Swift', parse, [{
  name: 'measures types, initializers, computed accessors and closures without counting extensions or signatures',
  source: lines(
    "protocol Readable {",
    "    func required() -> Int",
    "    var value: Int { get }",
    "}",
    "",
    "struct Record: Readable {",
    "    private var storage: Int = 1",
    "    init() {}",
    "    func required() -> Int { storage }",
    "    var value: Int { storage }",
    "    var update: Int {",
    "        get { storage }",
    "        set(updated) { storage = updated }",
    "    }",
    "    subscript(index: Int) -> Int { index + storage }",
    "}",
    "",
    "extension Record {",
    "    func increment() -> Int {",
    "        let operation = { (value: Int) in value + 1 }",
    "        let empty = {}",
    "        empty()",
    "        return operation(value)",
    "    }",
    "}",
    "",
    "enum State { case ready }",
    "actor Worker {}",
    "final class Resource {",
    "    deinit {}",
    "}",
  ),
  expect: {
    classes: 5, functions: 10,
    'cyclomaticFunctions:name,line,column': [
      ['Record.init', 8, 5], ['Record.required', 9, 5], ['Record.value.get', 10, 20],
      ['Record.update.get', 12, 9], ['Record.update.set', 13, 9],
      ['Record.subscript.get', 15, 34], ['Record.increment', 19, 5],
      [undefined, 20, 25], [undefined, 21, 21], ['Resource.deinit', 30, 5],
    ],
    'cyclomaticFunctions:value': Array(10).fill(1),
    'cognitiveFunctions:value': Array(10).fill(0),
    'function-parameters': [
      ['Record.init', 8, 8, 0], ['Record.required', 9, 9, 0], ['Record.value.get', 10, 10, 0],
      ['Record.update.get', 12, 12, 0], ['Record.update.set', 13, 13, 1], ['Record.subscript.get', 15, 15, 1],
      ['Record.increment.(anonymous)', 20, 20, 1], ['Record.increment.(anonymous)', 21, 21, 0],
      ['Record.increment', 19, 24, 0], ['Resource.deinit', 30, 30, 0],
    ],
  },
}, {
  name: 'counts if chains, guard conditions, switch guards, loops, catches and explicit returns',
  source: lines(
    "func choose(_ a: Bool, _ b: Bool, _ c: Bool) -> Int {",
    "    if a && b {",
    "        return 1",
    "    } else if c {",
    "        return 2",
    "    } else {}",
    "    return 0",
    "}",
    "",
    "func loopsAndSwitch(_ items: [Int], _ mode: Int) -> Int {",
    "    for item in items where item != 0 {",
    "        while item > 0 { break }",
    "    }",
    "    repeat { break } while false",
    "    switch mode {",
    "    case 1, 2: return 2",
    "    case let item where item > 10: return item",
    "    default: return 0",
    "    }",
    "}",
    "",
    "enum Fault: Error { case bad }",
    "func throwing(_ ready: Bool, _ value: Int?) -> Int {",
    "    do {",
    "        guard ready, let size = value else { throw Fault.bad }",
    "        return size > 0 ? size : 0",
    "    } catch let fault where fault is Fault {",
    "        return value ?? 1",
    "    } catch {",
    "        return 2",
    "    }",
    "}",
  ),
  expect: {
    // Two ifs and one &&. Three loops, a for where, two cases and one case where.
    // Guard plus its second condition, ternary, two catches, one where and one ??.
    'cyclomaticFunctions:name,value': [['choose', 4], ['loopsAndSwitch', 8], ['throwing', 8]],
    'cognitiveFunctions:value': [4, 5, 4],
    'boolean-logic': [['choose', 2, 2, 1]],
    'nested-control-flow': [['choose', 2, 6, 1], ['loopsAndSwitch', 12, 12, 2], ['throwing', 25, 25, 1]],
    'return-statements': [['choose', 1, 8, 3], ['loopsAndSwitch', 10, 20, 3], ['throwing', 23, 32, 3]],
  },
}, {
  name: 'preserves authored conditional branches and excludes compilation conditions from runtime decisions',
  source: lines('func source() -> Int {', '#if DEBUG && !TEST', ' if true { return 1 }',
    '#else', ' if false { return 2 }', '#endif', ' return 0', '}', ''),
  expect: {
    recovery: undefined, 'cyclomaticFunctions:value': [3], 'cognitiveFunctions:value': [2],
    'boolean-logic': [], 'return-statements': [['source', 1, 8, 3]],
  },
}, {
  name: 'uses Unicode code point columns and physical lines with BOM, CRLF and nested comments',
  source: '﻿// header\r\nfunc café() { let _ = "😀"; func naïve() {} }\r\n/* block\r\n /* nested */\r\n block */\r\n',
  expect: {
    lines: 5, commentLines: 4, codeLines: [2],
    cyclomaticFunctions: [
      { name: 'café', line: 2, column: 1, value: 1 },
      { name: 'café.naïve', line: 2, column: 28, value: 1 },
    ],
  },
}, {
  name: 'measures an empty tuple argument and its enclosing declarations',
  source: lines('func consume(_ value: Void) {}', '', 'struct Fixture {', '    func affected() {',
    '        consume(())', '    }', '    func nearby() -> Int { 7 }', '}'),
  expect: {
    classes: 1, functions: 3,
    'cyclomaticFunctions:name,line,value': [['consume', 1, 1], ['Fixture.affected', 4, 1], ['Fixture.nearby', 7, 1]],
    recovery: undefined,
  },
}, {
  name: 'recovers a clean named neighbor beside a broken expression',
  source: lines('struct Fixture {', '    func affected() {', '        consume(1 + )', '    }',
    '    func nearby() -> Int { 7 }', '}'),
  expect: {
    classes: 0, functions: 1,
    cyclomaticFunctions: [{ name: 'Fixture.nearby', line: 5, column: 5, value: 1 }],
    recovery: { reason: 'Expected "!"', location: 'line 3, column 20', omitted: 2 },
  },
}, {
  name: 'keeps only line facts when recovery has no measurable declarations',
  source: lines('func affected() {', '  consume(1 + )', '}'),
  expect: {
    codeLines: [1, 2, 3], lines: 3, commentLines: 0,
    functions: undefined, classes: undefined, cyclomaticFunctions: undefined, cognitiveComplexity: undefined, clones: undefined,
    recovery: { reason: 'Expected "!"', location: 'line 2, column 14', omitted: 1 },
  },
},
{ name: 'rejects invalid UTF-8', source: Buffer.from([0xff]), rejects: { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' } },
{
  name: 'preserves mixed short-circuit sequences through a parenthesized operand',
  source: lines('func chain(_ a: Bool, _ b: Bool, _ c: Bool, _ d: Bool) {', '  if (a && b && c) || d {}', '}', ''),
  expect: { 'cyclomaticFunctions:value': [5], 'cognitiveFunctions:value': [3], 'boolean-logic': [['chain', 2, 2, 3]] },
}]);

test('Swift pins clone spans, exact token hashes and interpolation-sensitive similar hashes', async () => {
  const source = clonesSource;
  assert.deepEqual(spans((await parse(source)).clones!.candidates),
    [[0, 433, 1, 17, 88, 16], [32, 433, 1, 17, 78, 16], [76, 431, 3, 16, 76, 14]]);
  const body = (candidates: readonly Candidate[]) => candidates[1];
  const { original } = await compareClones(parse, 'swift-tokens/v1', body, {
    original: source,
    formatted: source.replace('let decimal', 'let /* formatting */  decimal'),
    changed: source.replaceAll('value', 'data').replace('31', '8').replace('0xaf', '12')
      .replace('1.3', '8.2').replace('"first"', '"text"').replace('second', 'new').replace('true', 'false'),
  }, { exact: { formatted: true, changed: false }, similar: { formatted: true, changed: true } });
  assert.equal(original.exact, tokenHash([
    '{', 'let decimal = 31', 'let hex = 0xaf', 'let binary = 0b101', 'let ratio = 1.3',
    'let string = " first "', 'let raw = ####"second"####', 'let ready = true', 'let empty = false',
    'let tuple = ( decimal , hex , binary )', 'let amount = value + tuple . 0',
    'if ready && ! empty {', 'return amount + Int ( ratio ) + string . count + raw . count', '}', 'return 0', '}',
  ]));

  const interpolation = source.replace('"first"', '"first \\(decimal + value)"');
  await compareClones(parse, 'swift-tokens/v1', body, {
    original: interpolation,
    text: interpolation.replace('first ', 'changed '),
    operator: interpolation.replace('decimal + value', 'decimal - value'),
  }, { similar: { text: true, operator: false } });
});
