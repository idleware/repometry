import assert from 'node:assert/strict';
import { test } from 'node:test';
import plugin from '@repometry/language-dart';
import { cases, expectManifest, parser, recovery, grammarAsset } from './helpers/language.js';

const parse = parser(plugin, 'fixture.dart');

test('Dart registers only .dart with its pinned grammar and bundled WASM', async () => {
  await expectManifest(plugin, { id: 'language-dart', tools: { 'tree-sitter-dart-orchard': '0.7.1' }, languages: [['dart', ['**/*.dart']]],
    asset: grammarAsset('dart'), sha256: '421063f30fa26619b4e15b1a0515ab3d88a88a1c2de48562f2d4440812d15bb8' });
});

cases('Dart', parse, [{
  name: 'leaves other suffixes outside', source: 'int x() => 0;', path: 'fixture.darts', rejects: /No grammar for fixture\.darts/,
}, {
  name: 'counts local functions, method parameters, comments and class-like scopes',
  source: [
    '/// Class docs',
    'class Value {',
    '  final int value;',
    '  Value.make(this.value) {}',
    '  int get size => value;',
    '  int show(int x, {required int y, int z = 0}) {',
    '    int local() => y + z;',
    '    return x + local();',
    '  }',
    '}',
    'mixin Extra { void help() {} }',
    'extension Label on String { int lengthen() => length + 1; }',
    '',
  ].join('\n'),
  expect: {
    lines: 12, commentLines: 1, classes: 3,
    'cyclomaticFunctions:name,line,value': [
      ['Value.make', 4, 1], ['Value.size', 5, 1], ['Value.show', 6, 1], ['Value.show.local', 7, 1],
      ['Extra.help', 11, 1], ['Label.lengthen', 12, 1],
    ],
  },
  then: facts => assert.equal(facts.observations?.find(row => row.check === 'function-parameters' && row.anchor === 'Value.show')?.value, 3),
}, {
  name: 'counts each named logical operator and preserves the operator sequence',
  source: [
    'int choose(bool a, bool b, bool c, int x) {',
    '  if (a && b || c) return 1;',
    '  else if (b) return 2;',
    '  return x > 0 ? x : 0;',
    '}',
  ].join('\n'),
  expect: { 'cyclomaticFunctions:value': [6], 'cognitiveFunctions:value': [5], 'boolean-logic:value': [2] },
}, {
  name: 'counts one branch per exception handler and measures its nesting',
  source: [
    'void send(bool shouldSend) {',
    '  try {',
    '    if (shouldSend) perform();',
    '  } on StateError {',
    '    retry();',
    '  } on FormatException catch (error) {',
    '    report(error);',
    '  } catch (error, stack) {',
    '    if (shouldSend) report(error);',
    '  } finally {',
    '    cleanup();',
    '  }',
    '}',
  ].join('\n'),
  expect: {
    'cyclomaticFunctions:name,line,value': [['send', 1, 6]], 'cognitiveFunctions:value': [6],
    'function-parameters:line,endLine': [[1, 13]], 'nested-control-flow:value': [2],
  },
}, {
  name: 'names mixin members, operators and factory constructors',
  source: [
    'mixin Extra {', '  void help() {}', '}',
    'class V {', '  V operator +(V other) => this;', '  bool operator ==(Object other) => true;',
    '  factory V.named(int x) => V();', '  factory V(int x, int y) { return V.named(x); }', '}',
  ].join('\n'),
  expect: {
    'cyclomaticFunctions:name,line': [['Extra.help', 2], ['V.+', 5], ['V.==', 6], ['V.named', 7], ['V.V', 8]],
    'function-parameters:anchor,value': [['Extra.help', 0], ['V.+', 1], ['V.==', 1], ['V.named', 1], ['V.V', 2]],
  },
}, {
  name: 'counts a switch expression case unless it is an unguarded wildcard, and counts its guard',
  source: [
    "String f(int x) => switch (x) {", "  1 => 'a',", "  2 when x > 1 => 'b',", "  _ => 'z',", '};',
    "String g(int x) => switch (x) {", "  _ when x > 3 => 'big',", "  3 => 'three',", '};',
  ].join('\n'),
  expect: { 'cyclomaticFunctions:name,value': [['f', 4], ['g', 4]] },
  then: facts => assert.equal(facts.cognitiveFunctions?.find(row => row.name === 'f')?.value, 1),
}, {
  name: 'counts a switch statement case and its guard but not the default',
  source: ['void h(int x) {', '  switch (x) {', '    case 1:', '      break;', '    case 2 when x > 1:', '      break;',
    '    default:', '      break;', '  }', '}'].join('\n'),
  expect: { 'cyclomaticFunctions:name,value': [['h', 4]] },
}, {
  name: 'counts a case unless it is an unguarded wildcard or a bare var or final pattern, which always match',
  source: [
    "String f(Object x) => switch (x) {", "  int y => 'a',", "  final int y => 'b',", "  var y when y == 1 => 'c',", "  var y => 'd',", '};',
    "String g(Object x) => switch (x) {", "  1 => 'a',", "  final y => 'b',", '};',
    'void h(Object x) {', '  switch (x) {', '    case final int y:', '      break;', '    case final y when y == 2:', '      break;',
    '    case _:', '      break;', '  }', '}',
    'void k(Object x) {', '  switch (x) {', '    case 1:', '      break;', '    case var y:', '      break;', '  }', '}',
  ].join('\n'),
  expect: { 'cyclomaticFunctions:name,value': [['f', 5], ['g', 2], ['h', 4], ['k', 2]] },
}, {
  name: 'keeps neighbouring declarations and reports a recovery', source: 'int first() => 1;\nint broken() { return ;??? }\nint last() => 3;\n',
  expect: { 'cyclomaticFunctions:name': ['first', 'last'], 'recovery:omitted': 1 },
  then: facts => assert.match(recovery(facts)!.location, /^line 2, column \d+$/),
}, {
  name: 'reports a line-only recovery', source: 'void broken(int x) { return x\n',
  expect: { lines: 1, functions: undefined, classes: undefined },
  then: facts => assert.ok(recovery(facts)),
}]);
