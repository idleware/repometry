import assert from 'node:assert/strict';
import { test } from 'node:test';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import plugin, { scala } from '@repometry/language-scala';
import {
  cases, compareClones, expectManifest, fixtureDirectory, flowCases, inspectTree, lines, metricsOf, parser, providerOf,
} from './helpers/language.js';

const parse = parser(plugin, 'example.scala');

test('Scala publishes its pinned parser and limits the selector to .scala', async () => {
  await expectManifest(plugin, { id: 'language-scala', tools: { 'tree-sitter-scala': '0.26.14' }, languages: [['scala', ['**/*.scala']]] });
  assert.equal(scala.language.color, '#c22d40');
});

const flows = [
  ['match with alternatives, guards and a catch-all binder', [
    'subject match {', '  case 1 | 2 if p => if q then 1 else 0', '  case n @ _ => n', '}',
  ], 4, 6, 2],
  ['indented match with a constant, guarded wildcard and variable', [
    'subject match', '  case CAP => 1', '  case _ if p => 2', '  case n => n',
  ], 3, 3, 2],
  ['catch clauses, guards and finally', [
    'try 1', 'catch', '  case _: Exception if p => 2', '  case _ => 3', 'finally', '  if q then ()',
  ], 5, 4, 2],
  ['an inline catch', ['try 1 catch case _: Exception => 2'], 2, 1, 1],
  ['an expression catch', ['try 1 catch handler'], 2, 1, 1],
  ['for generators, aliases and guards', [
    'for {', '  x <- xs', '  y = x * 2', '  if y > 0', '  z <- xs', '  if z == x', '}', 'yield if p then y else z',
  ], 6, 8, 2],
  ['indented for with a case generator', [
    'for', '  case Some(x) <- xs', '  y = x * 2', '  if y > 0', '  z <- xs', '  if z == x', 'yield', '  if p then y else z',
  ], 6, 8, 2],
  ['Scala 2 do while', ['do { if (p) work() } while (q)'], 3, 3, 2],
] as const;

const commented = [
  '#!/opt/scala', '/* outer', '   /* inner */', '   outer */', 'val a = """/*', '// retained as literal text', '*/"""',
  'val b = s"""${', '  /* inside ${ } */', '  1 // mixed code and comment', '} end"""',
];
const commentedFacts = { commentLines: 5, codeLines: [5, 6, 7, 8, 10, 11] };

cases('Scala', parse, [{
  name: 'counts concrete methods and class-like declarations with source names and positions',
  source: lines(
    'package sample',
    'trait API:',
    '  def unimplemented[A](p: A): Int',
    '  def concrete: Int = 0',
    'end API',
    'class Outer(p: Int):',
    '  object Inner:',
    '    def `×`[A](a: A, b: Int = 2)(using Ordering[A], DummyImplicit): Int =',
    '      def local(x: Int)(implicit tag: Long): Int = x',
    '      val text = "🎛"; val f = (x: Int, _: String) => if x == 0 then 0 else local(x)',
    '      return 0',
    '    end `×`',
    '  def this() = this(0)',
    '  given ord: Ordering[Int] with',
    '    def compare(a: Int, b: Int) = 0',
    '  given Ordering[Long] = ???',
    '  extension (self: Int)',
    '    def plus(x: Int) = self + x',
    '  def anonymous = new API { def unimplemented[A](p: A) = 1 }',
    '  val regular = new Outer(2)',
    'end Outer',
    'case class Data(id: Int)',
    'enum E:',
    '  case A, B',
    '  case C(n: Int)',
    'package object helper { def x = () }',
  ),
  expect: {
    classes: 8, functions: 10,
    cyclomaticFunctions: [
      { name: 'API.concrete', line: 4, column: 3, value: 1 },
      { name: 'Outer.Inner.`×`', line: 8, column: 5, value: 1 },
      { name: 'Outer.Inner.`×`.local', line: 9, column: 7, value: 1 },
      { line: 10, column: 31, value: 2 },
      { name: 'Outer.this', line: 13, column: 3, value: 1 },
      { name: 'Outer.ord.compare', line: 15, column: 5, value: 1 },
      { name: 'Outer.plus', line: 18, column: 5, value: 1 },
      { name: 'Outer.anonymous', line: 19, column: 3, value: 1 },
      { name: 'Outer.anonymous.unimplemented', line: 19, column: 29, value: 1 },
      { name: 'helper.x', line: 26, column: 25, value: 1 },
    ],
    'cognitiveFunctions:value': [0, 0, 0, 2, 0, 0, 0, 0, 0, 0],
    'function-parameters:anchor,value': [
      ['API.concrete', 0], ['Outer.Inner.`×`.local', 2], ['Outer.Inner.`×`.(anonymous)', 2], ['Outer.Inner.`×`', 4],
      ['Outer.this', 0], ['Outer.ord.compare', 2], ['Outer.plus', 2], ['Outer.anonymous.unimplemented', 1],
      ['Outer.anonymous', 0], ['helper.x', 0],
    ],
  },
  then: facts => assert.deepEqual(facts.observations?.filter(row => row.check === 'return-statements' && row.value), [
    { check: 'return-statements', anchor: 'Outer.Inner.`×`', label: 'Outer.Inner.`×` · Return statements', line: 8, endLine: 12, value: 1 },
  ]),
}, {
  name: 'tracks independent explicit and case-based functions and lexical arities',
  source: lines(
    'object Demo:',
    '  def top =',
    '    val empty = () => 4',
    '    val typed = { x: (Int, Int) => val local = 0; x }',
    '    val old = { implicit x => x }',
    '    val context = (x: Int) ?=> x',
    '    val polymorphic = [A] => (a: A) => a',
    '    val partial = { case 1 => 2; case _ => 3 }',
    '    val collect = List(1).collect { case x if x > 0 => x }',
    '    val other: PartialFunction[Int, Int] =',
    '      case 1 => 2',
    '      case _ => 3',
    '    val callback = (x: Int) => { if (x > 0) return x; 0 }',
    '    return 7',
    '  def usingTypes(using Foo, => Bar, Zam*): Int = 0',
  ),
  expect: {
    functions: 11,
    'cyclomaticFunctions:name,line,value': [
      ['Demo.top', 2, 1], [undefined, 3, 1], [undefined, 4, 1], [undefined, 5, 1], [undefined, 6, 1],
      [undefined, 7, 1], [undefined, 8, 2], [undefined, 9, 2], [undefined, 11, 2], [undefined, 13, 2],
      ['Demo.usingTypes', 15, 1],
    ],
    'function-parameters:value': [0, 1, 1, 1, 1, 1, 1, 1, 1, 0, 3],
    cognitiveComplexity: 2,
  },
  then: facts => assert.deepEqual(facts.observations?.filter(row => row.check === 'return-statements' && row.value)
    .map(({ anchor, line, value }) => [anchor, line, value]), [['Demo.top.(anonymous)', 13, 1], ['Demo.top', 2, 1]]),
}, {
  name: 'indentation and braces preserve control-flow depth and complexity',
  source: lines(
    'def byBraces(p: Boolean, q: Boolean): Int = {',
    '  if (p) 0 else if (q) { while (p) { if (q) return 1 }; 2 } else 3',
    '}',
    'def byIndentation(p: Boolean, q: Boolean): Int =',
    '  if p then 0',
    '  else',
    '    if q then',
    '      while p do',
    '        if q then return 1',
    '      2',
    '    else 3',
    'def explicitNested(p: Boolean, q: Boolean) = if p then 0 else { if q then 1 else 2 }',
  ),
  expect: {
    'cyclomaticFunctions:value': [5, 5, 3], 'cognitiveFunctions:value': [8, 8, 5],
    'nested-control-flow:value': [3, 3, 2], 'return-statements:value': [1, 1, 0],
  },
}, {
  name: 'counts short-circuit operator spellings and preserves arithmetic and method spelling',
  source: lines(
    'def logical(a: Boolean, b: Boolean, c: Boolean, d: Boolean) = {',
    '  val total = 1 + 2 * 3',
    '  val called = a.&&(b)',
    '  if (a && (b && c) || d) 1 else 0',
    '}',
  ),
  expect: {
    cyclomaticFunctions: [{ name: 'logical', line: 1, column: 1, value: 5 }],
    cognitiveFunctions: [{ name: 'logical', line: 1, column: 1, value: 4 }],
    'boolean-logic:line,endLine,value': [[4, 4, 3]],
  },
},
...flowCases('method', body => lines('def method =', ...body), flows), {
  name: 'counts nested comments, shebang, and comments inside interpolations without counting quoted markers in CRLF source',
  source: Buffer.from([...commented, ''].join('\r\n')), expect: { lines: 11, ...commentedFacts },
}, {
  name: 'counts the same comments in a longer file', source: lines(...commented, '', 'val c = 1'),
  expect: { commentLines: commentedFacts.commentLines, codeLines: [...commentedFacts.codeLines, 13] },
},
{ name: 'finds no clones in a small method', source: lines('def small = 3'), expect: { 'clones:candidates': [] } },
{ name: 'rejects strict syntax errors', source: lines('def broken(x: Int = {'),
  rejects: { name: 'SyntaxError', message: /line 1, column \d+/ } },
{ name: 'rejects encoding errors', source: Uint8Array.of(0xff), rejects: { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' } },
{ name: 'leaves .sc outside the selector', source: lines('def valid = 1'), path: 'script.sc',
  rejects: { message: 'No grammar for script.sc' } },
]);

test('Scala clone tokens preserve operators and exact interpolation while abstracting identifiers and literals', async () => {
  const source = (name: string, initial: number, content: string, operator = '+', reformat = false) => lines(
    `def ${name}(in: Int): Int = {`, ...(reformat ? ['  // a comment', ''] : []),
    '  val title = s"' + content + ' $in"',
    ...Array.from({ length: 15 }, (_, index) => `  val a${index} = in ${operator}${reformat ? '  ' : ' '}${initial + index}`),
    '  in', '}',
  );
  const { original, formatted } = await compareClones(parse, 'scala-tokens/v1', (candidates, facts) => {
    assert.deepEqual(facts.clones?.codeLines, facts.codeLines);
    return candidates.find(item => item.start === 0);
  }, {
    original: source('sample', 1, 'first'), formatted: source('sample', 1, 'first', '+', true),
    renamed: source('other', 2, 'first'), content: source('sample', 1, 'second'), operator: source('sample', 1, 'first', '-'),
  }, { exact: { formatted: true, renamed: false, content: false }, similar: { renamed: true, content: true, operator: false } });
  assert.deepEqual([original.line, original.endLine, original.codeLines], [1, 19, 19]);
  assert.deepEqual([formatted.line, formatted.endLine, formatted.codeLines], [1, 21, 19]);
});

test('Scala exposes report measurements through the registered public manifest', async t => {
  const directory = await fixtureDirectory(t, {
    'Main.scala': '// Example\nobject Main:\n  def choose(p: Boolean) = if p then 1 else 0\n',
    'script.sc': 'def unsupported = 1\n',
    'script.js': 'const sample = 1;\n',
  });
  const report = await inspectTree(directory, [plugin]);
  assert.equal(report.status, 'complete');
  assert.deepEqual(report.scope, { files: 2, parsed: 2 });
  assert.equal(providerOf(report, 'Main.scala'), 'language-scala/parse');
  assert.equal(providerOf(report, 'script.sc'), undefined);
  const metrics = metricsOf(report, 'Main.scala');
  assert.equal(metrics[definitions.lines], 3);
  assert.equal(metrics[definitions.codeLines], 2);
  assert.equal(metrics[definitions.comments], 1);
  assert.equal(metrics[definitions.functions], 1);
  assert.equal(metrics[definitions.classes], 1);
  assert.equal(metrics[definitions.cognitiveComplexity], 2);
  assert.deepEqual(report.measurements.find(row => row.path === 'Main.scala' && row.definition === definitions.complexity), {
    definition: definitions.complexity, target: 'function', path: 'Main.scala',
    line: 3, column: 3, name: 'Main.choose', value: 2,
  });
});
