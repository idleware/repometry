import assert from 'node:assert/strict';
import { test } from 'node:test';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import plugin from '@repometry/language-c';
import type { Case } from './helpers/language.js';
import {
  cases, compareClones, expectManifest, fixtureDirectory, inspectTree, lines, metricsOf, parser, providerOf, recovery,
} from './helpers/language.js';

const parse = parser(plugin, 'example.c');

test('C shorthand fallback keeps the path without scoring a conditional', async () => {
  const result = await parse(`int fallback(int a, int b) { return a ?: b; }
int choose(int a, int b, int c) { return a ? b : c; }`);
  assert.deepEqual(result.cognitiveFunctions?.map(row => row.value), [0, 1]);
  assert.deepEqual(result.cyclomaticFunctions?.map(row => row.value), [2, 2]);
  assert.deepEqual(result.observations?.filter(row => row.check === 'nested-control-flow').map(row => row.anchor), ['choose']);
});


const declarations = lines(
  'struct Forward;',
  'enum Tag { TAG };',
  'typedef struct A {',
  '    union U { int first; long second; } member;',
  '} A;',
  'typedef struct { int value; } Anonymous;',
  'struct Forward *only_reference;',
  'int prototype(int);',
  'typedef int Callback(int);',
  'static int target(int x) { return x; }',
  'int (*factory(void))(int) { return target; }',
);

const validNeighbor = lines(
  '#define NORETURN /* language-level annotation in an ordinary build */',
  '',
  'int damaged(int value NORETURN)',
  '{',
  '    return value + 1;',
  '}',
  '',
  'struct Forward;',
  'typedef struct Record {',
  '    int value;',
  '} Record;',
  '',
  'int nearby(int value)',
  '{',
  '    return value;',
  '}',
);

test('C opts into tolerant measurement for .c and .h', async () => {
  await expectManifest(plugin, { id: 'language-c', tools: { 'tree-sitter-c': '0.24.2' }, languages: [['c', ['**/*.c', '**/*.h']]] });
  assert.match(plugin.create().operations[0]!.implementation!, /tree-sitter-root-recovery/);
});

const prefix = 'const char *label = "🎛"; ';

cases('C', parse, [
  ...['source.c', 'header.h'].map((path): Case => ({
    name: 'counts only complete function, struct, union, and enum definitions in ' + path, source: declarations, path,
    expect: {
      recovery: undefined, classes: 4, functions: 2,
      cyclomaticFunctions: [{ name: 'target', line: 10, column: 1, value: 1 }, { name: 'factory', line: 11, column: 1, value: 1 }],
      'function-parameters:value': [1, 0], 'return-statements:value': [1, 1],
    },
  })), {
    name: 'counts no definitions in a header of declarations', path: 'empty.h',
    source: lines('#define COUNT 10', 'struct Forward;', 'extern int onlyPrototype(void);'),
    expect: { recovery: undefined, functions: 0, classes: 0 },
  }, {
    name: 'parameters follow the closest declarator, including old-style and variadic forms',
    source: lines(
      'int (*factory(int selector, const char *path))(int target) { return 0; }',
      'static int walk(int x[static 2], int (*callback)(int, int), ...) { return 0; }',
      'int old(a, b)', 'int a;', 'int b;', '{ return a + b; }',
      'void none(void) { }',
    ),
    expect: {
      recovery: undefined, 'cyclomaticFunctions:name': ['factory', 'walk', 'old', 'none'],
      'function-parameters:value': [2, 3, 2, 0], 'return-statements:value': [1, 1, 1, 0],
    },
  }, {
    name: 'measures executable flow in authored branches and ignores preprocessor conditions',
    source: lines(
      'int method(int x, int z) {',
      '#if defined(A) && defined(B)', '  if (x && z) goto done;',
      '#elif defined(C) || defined(D)', '  if (z) return x;',
      '#else', '  x += z;', '#endif',
      '  if (x > z) return x;',
      '  else if (x < z) return z;',
      '  else { while (z) { if (x) break; } }',
      '  switch (x) { case 0: case 1: return 1; default: if (z) return 0; }',
      '  for (; x; ++x) { do { x--; } while (z); }',
      '  done:', '  return x ? 1 : 0;',
      '}',
    ),
    expect: {
      recovery: undefined,
      cyclomaticFunctions: [{ name: 'method', line: 1, column: 1, value: 14 }],
      cognitiveFunctions: [{ name: 'method', line: 1, column: 1, value: 19 }],
      'nested-control-flow:value': [3], 'return-statements:value': [6], 'boolean-logic:line,value': [[3, 1]],
    },
  }, {
    name: 'groups logic sequences and gives default no extra switch point',
    source: lines(
      'int logical(int a, int b, int c, int d) { if (a && (b && c) || d) return a; return b; }',
      'int without_default(int x) { switch (x) { case 1: return 1; case 2: return 2; } return 0; }',
      'int with_default(int x) { switch (x) { case 1: return 1; case 2: return 2; default: return 0; } }',
    ),
    expect: {
      'cyclomaticFunctions:value': [5, 3, 3], 'cognitiveFunctions:value': [3, 1, 1],
      'boolean-logic:value': [3], 'nested-control-flow:value': [1, 1, 1],
    },
  }, {
    name: 'reports code point positions, CRLF lines and comment-only lines',
    source: [
      '// separately commented', '/* spanning', '   two lines */', '',
      'const char *literal = "/* this is text */"; // mixed', prefix + 'int f(void) { return 0; }', '',
    ].join('\r\n'),
    expect: {
      lines: 6, commentLines: 3, codeLines: [5, 6],
      cyclomaticFunctions: [{ name: 'f', line: 6, column: [...prefix].length + 1, value: 1 }],
    },
  }, {
    name: 'drops a damaged function and keeps valid neighbors with original positions', source: validNeighbor,
    expect: {
      classes: 1, functions: 1, cyclomaticFunctions: [{ name: 'nearby', line: 13, column: 1, value: 1 }],
      'return-statements:value': [1], 'recovery:omitted': 1, 'recovery:location': 'line 3, column 22',
      'clones:scheme': 'c-tokens/v1',
    },
  }, {
    name: 'keeps physical facts when no declaration survives', source: lines('/* comment */', 'int missing( {'), path: 'bad.h',
    expect: { functions: undefined, classes: undefined, clones: undefined, lines: 2, commentLines: 1, codeLines: [2] },
    then: facts => assert.ok(recovery(facts)),
  },
  { name: 'rejects non-UTF-8', source: Uint8Array.of(0xff), rejects: { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' } },
  { name: 'leaves C++ to its own grammar', source: lines('int sample(void) { return 0; }'), path: 'sample.cpp',
    rejects: { message: 'No grammar for sample.cpp' } },
]);

test('C clone tokens preserve operators and normalize identifiers and literals', async () => {
  const fixture = (name: string, first: number, operator = '+', format = false) => lines(
    'int ' + name + '(int x) {', ...(format ? ['  /* annotation */', ''] : []), '  int total = 0;',
    ...Array.from({ length: 16 }, (_, index) => '  total = total ' + operator + (format ? '  ' : ' ') + (first + index) + ' * x;'),
    '  return total;', '}',
  );
  const { original, formatted } = await compareClones(parse, 'c-tokens/v1', candidates => candidates.find(item => item.start === 0), {
    original: fixture('sample', 1), formatted: fixture('sample', 1, '+', true),
    renamed: fixture('other', 19), operator: fixture('sample', 1, '-'),
  }, { exact: { formatted: true, renamed: false }, similar: { renamed: true, operator: false } });
  assert.deepEqual([original.line, original.endLine, original.codeLines], [1, 20, 20]);
  assert.deepEqual([formatted.endLine, formatted.codeLines], [22, 20]);
});

test('explicit C manifest surfaces recovered declarations and keeps plain headers selectable', async t => {
  const directory = await fixtureDirectory(t, {
    'sample.c': validNeighbor, 'plain.h': declarations, 'exclude.cpp': 'int unaffected() { return 1; }\n',
  });
  const report = await inspectTree(directory, ['@repometry/language-c']);
  assert.equal(report.status, 'complete');
  assert.deepEqual(report.scope, { files: 2, parsed: 2, recovered: 1 });
  assert.equal(providerOf(report, 'plain.h'), 'language-c/parse');
  assert.equal(metricsOf(report, 'plain.h')[definitions.classes], 4);
  assert.equal(metricsOf(report, 'sample.c')[definitions.functions], 1);
  assert.equal(report.diagnostics[0]?.operation, 'source/recovered');
  assert.match(report.diagnostics[0]!.message, /line 3, column 22\. Declarations omitted: 1\./);
});
