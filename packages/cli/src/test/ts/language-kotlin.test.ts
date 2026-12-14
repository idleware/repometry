import assert from 'node:assert/strict';
import { test } from 'node:test';
import plugin from '@repometry/language-kotlin';
import { cases, compareClones, flowCases, lines, parser, recovery } from './helpers/language.js';

const parse = parser(plugin, 'Example.kt');

const flows = [
  ['if and else if', ['if (first) useFirst() else if (second) useSecond() else fallback()'], 3, 3, 1],
  ['an else block with nested flow', ['if (ready) work() else {', '  while (ready) work()', '}'], 3, 4, 2],
  ['an empty else', ['if (ready) work() else;'], 2, 2, 1],
  ['nested for, while and do-while', ['for (job in jobs) {', '  while (ready) {', '    do {', '      job.run()',
    '    } while (!done)', '  }', '}'], 4, 6, 3],
  ['when arms', ['when (kind) {', '  1, 2 -> heat()', '  in 3..4 -> chill()', '  is Int -> mix()', '  else -> rest()', '}'], 4, 1, 1],
  ['catch and finally', ['try {', '  work()', '} catch (bad: IllegalArgumentException) {', '  repair()',
    '} catch (bad: IllegalStateException) {', '  postpone()', '} finally {', '  close()', '}'], 3, 2, 1],
  ['Elvis', ['val selected = choice ?: fallback'], 2, 0, 0],
  ['loop exits', ['jobsLoop@ for (job in jobs) {', '  if (paused) continue@jobsLoop',
    '  if (done) break@jobsLoop', '}'], 4, 5, 2],
] as const;

cases('Kotlin', parse, [{
  name: 'locates functions, constructors, accessors and lambdas in named scopes',
  source: [
    'interface Contract {', '  fun work(n: Int): Int', '}',
    'class Gate(private val threshold: Int) : Contract {',
    '  private var calls = 0', '    get() { return field }', '    set(value) { field = value }',
    '  constructor() : this(1) {}',
    '  override fun work(n: Int): Int {',
    '    fun check(v: Int = 1): Int = if (v > 0) v else threshold',
    '    val f = fun(v: Int): Int { return v + 1 }',
    '    val g: (Int, Int) -> Int = { a, b -> if (a > b) a else b }',
    '    val badge = "🎛"; val h: () -> Int = { 1 }',
    '    return g(check(n), f(h()))', '  }',
    '  companion object {', '    fun make() = Gate()', '  }', '}',
    'object Service {', '  fun ping() {}', '}', '',
  ].join('\r\n'),
  expect: {
    classes: 4, functions: 10,
    cyclomaticFunctions: [
      { name: 'Gate.calls.get', line: 6, column: 5, value: 1 },
      { name: 'Gate.calls.set', line: 7, column: 5, value: 1 },
      { name: 'Gate.constructor', line: 8, column: 3, value: 1 },
      { name: 'Gate.work', line: 9, column: 3, value: 1 },
      { name: 'Gate.work.check', line: 10, column: 5, value: 2 },
      { line: 11, column: 13, value: 1 },
      { line: 12, column: 32, value: 2 },
      { line: 13, column: 41, value: 1 },
      { name: 'Gate.Companion.make', line: 17, column: 5, value: 1 },
      { name: 'Service.ping', line: 21, column: 3, value: 1 },
    ],
    'function-parameters': [
      ['Gate.calls.get', 6, 6, 0], ['Gate.calls.set', 7, 7, 1], ['Gate.constructor', 8, 8, 0],
      ['Gate.work.check', 10, 10, 1],
      ['Gate.work.(anonymous)', 11, 11, 1], ['Gate.work.(anonymous)', 12, 12, 2],
      ['Gate.work.(anonymous)', 13, 13, 0], ['Gate.work', 9, 15, 1],
      ['Gate.Companion.make', 17, 17, 0], ['Service.ping', 21, 21, 0],
    ],
    'return-statements': [
      ['Gate.calls.get', 6, 6, 1], ['Gate.calls.set', 7, 7, 0], ['Gate.constructor', 8, 8, 0],
      ['Gate.work.check', 10, 10, 0],
      ['Gate.work.(anonymous)', 11, 11, 1], ['Gate.work.(anonymous)', 12, 12, 0],
      ['Gate.work.(anonymous)', 13, 13, 0], ['Gate.work', 9, 15, 1],
      ['Gate.Companion.make', 17, 17, 0], ['Service.ping', 21, 21, 0],
    ],
    cognitiveComplexity: 4,
  },
}, {
  name: 'counts enum and anonymous object bodies and measures constructor delegation',
  source: [
    'enum class State {', '  ACTIVE, IDLE;', '  fun label() = name', '}',
    'class Parent(val state: State) {',
    '  constructor(active: Boolean) : this(if (active) State.ACTIVE else State.IDLE)',
    '  val listener = object {', '    fun call() { return }', '  }', '}', '',
  ].join('\n'),
  expect: {
    classes: 3, functions: 3,
    cyclomaticFunctions: [
      { name: 'State.label', line: 3, column: 3, value: 1 },
      { name: 'Parent.constructor', line: 6, column: 3, value: 2 },
      { name: 'Parent.call', line: 8, column: 5, value: 1 },
    ],
    'nested-control-flow': [['Parent.constructor', 6, 6, 1]], cognitiveComplexity: 2,
  },
}, {
  name: 'counts declared parameters and keeps default-value branches in the enclosing scope',
  source: [
    'fun String.pick(index: Int = if (isEmpty()) 0 else 1, vararg values: Int): Int {',
    '  val unpack: (Pair<Int, Int>, Int) -> Int = read@{ (left, right), weight ->',
    '    return@read left * weight + right',
    '  }',
    '  val bump: (Int) -> Int = { it + 1 }',
    '  return unpack(index to values.size, bump(2))', '}', '',
  ].join('\n'),
  expect: {
    'function-parameters': [['pick.(anonymous)', 2, 4, 2], ['pick.(anonymous)', 5, 5, 0], ['pick', 1, 7, 2]],
    'return-statements': [['pick.(anonymous)', 2, 4, 1], ['pick.(anonymous)', 5, 5, 0], ['pick', 1, 7, 1]],
    'cyclomaticFunctions:value': [1, 1, 1], cognitiveComplexity: 2, 'nested-control-flow': [[undefined, 1, 1, 1]],
  },
},
...flowCases('runJob', body => lines('fun runJob() {', ...body, '}'), flows), {
  name: 'locates grouped boolean expressions and the deepest flow', path: 'Example.kts',
  source: [
    'fun route(a: Boolean, b: Boolean, c: Boolean, d: Boolean) {',
    '  if ((a && b) && c || d) {', '    while (a || (b && c)) {', '      return', '    }', '  }', '}',
    'if (delayed) fallback()', '',
  ].join('\n'),
  expect: {
    cyclomaticFunctions: [{ name: 'route', line: 1, column: 1, value: 8 }],
    cognitiveFunctions: [{ name: 'route', line: 1, column: 1, value: 7 }],
    cognitiveComplexity: 8,
    'boolean-logic': [['route', 2, 2, 3], ['route', 3, 3, 2]],
    'nested-control-flow': [['route', 3, 5, 2], [undefined, 8, 8, 1]],
    'file-complexity': [[undefined, undefined, undefined, 8]],
  },
}, {
  name: 'counts script shebangs and nested block comments while keeping raw string content', path: 'Example.kts',
  source: [
    '#!/usr/bin/env kotlin', '/* Outer', '  /* Nested */', '  still outer', '*/', '',
    'val status = """', '  // literal text', '  /* literal text */', '""" // inline note',
    '// closing note', '',
  ].join('\n'),
  expect: { lines: 11, commentLines: 6, codeLines: [7, 8, 9, 10], functions: 0 },
}, {
  name: 'keeps suspend callable and usable as an argument name beside suspend declarations',
  source: lines(
    'suspend fun stepped(): Int {',
    '  val block = suspend { 1 }',
    '  handler(suspend = { value -> value })',
    '  return block()',
    '}',
  ),
  expect: {
    functions: 3, recovery: undefined,
    'cyclomaticFunctions:name,line,value': [['stepped', 1, 1], [undefined, 2, 1], [undefined, 3, 1]],
  },
}, {
  name: 'accepts dynamic as a variable name and as a type',
  source: lines('fun result(value: dynamic) {', '  var dynamic = 0', '  dynamic++', '}'),
  expect: { recovery: undefined, 'cyclomaticFunctions:name,line,value': [['result', 1, 1]] },
}, {
  name: 'keeps modified primary constructors attached across lines',
  source: lines(
    '@JvmInline',
    'public value class ChannelResult<out T>',
    '@PublishedApi internal constructor(@PublishedApi internal val holder: Any?) {',
    '  fun getOrNull(): T? = holder as? T',
    '}',
    'class Ordinary(private val value: Int) {',
    '  fun read() = value',
    '}',
    'class Embedded',
    'actual constructor(private val value: Int) {',
    '  fun read() = value',
    '}',
  ),
  expect: {
    recovery: undefined, classes: 3,
    'cyclomaticFunctions:name,line,value': [
      ['ChannelResult.getOrNull', 4, 1], ['Ordinary.read', 7, 1], ['Embedded.read', 11, 1],
    ],
  },
}, {
  name: 'starts a DSL get call after a local property and retains real accessors',
  source: lines(
    'fun flow() = testApplication {',
    '  val config = environment.config',
    '  get("a") { use(config) }',
    '}',
    'class Access {',
    '  val current = 1',
    '    get() = field',
    '}',
  ),
  expect: {
    recovery: undefined, functions: 4,
    'cyclomaticFunctions:name,line,value': [
      ['flow', 1, 1], [undefined, 1, 1], [undefined, 3, 1], ['Access.current.get', 7, 1],
    ],
  },
}, {
  name: 'counts annotated loops in the enclosing function',
  source: lines(
    'fun iterate(items: List<Int>): Int {',
    '  var result = 0',
    '  @Suppress("ControlFlowWithEmptyBody")',
    '  for (unit in items) {',
    '    if (unit > 0) result += unit',
    '  }',
    '  @Suppress("ControlFlowWithEmptyBody")',
    '  while (result < 0) {}',
    '  return result',
    '}',
  ),
  expect: { recovery: undefined, functions: 1, 'cyclomaticFunctions:name,line,value': [['iterate', 1, 4]] },
}, {
  name: 'finds no clones in a short function', source: 'fun short() = 1\n', expect: { 'clones:candidates': [] },
}, {
  name: 'keeps line facts and the error location without intact declarations', source: 'fun missing(\n',
  expect: {
    recovery: { omitted: 0, reason: 'Expected ")"', location: 'line 1, column 13' }, functions: undefined, codeLines: [1],
  },
}, {
  name: 'measures the intact method inside a damaged class',
  source: [
    'class Worker {', '    fun broken(): Int = (1 + )',
    '    fun good(flag: Boolean) = if (flag) 1 else 2', '}', '',
  ].join('\n'),
  expect: {
    recovery: { omitted: 2, reason: 'Expected "identifier"', location: 'line 2, column 29' },
    classes: 0, functions: 1, cyclomaticFunctions: [{ name: 'Worker.good', line: 3, column: 5, value: 2 }],
  },
}]);

test('Kotlin recovers comment rows around multi-dollar strings and a string left open at the end of its line', async () => {
  const facts = await parse(lines(
    'context(project: Project)',
    'fun damaged() {',
    '  val m = $$"""',
    '  // literal one',
    '  ${ unclosed',
    '  $${ 1 /* } */ + 2 // inside',
    '  }',
    '  // literal three */',
    '  """',
    '  val n = $$"line $${ 1 /* c */ } // text',
    '  // comment A',
    '  val o = "unterminated',
    '  // comment B',
    '  val p = 1 // comment C',
    '}',
  ), 'Example.kts');
  assert.ok(recovery(facts));
  assert.equal(facts.lines, 15);
  assert.equal(facts.commentLines, 2);
  assert.deepEqual(facts.codeLines, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 15]);
});

test('Kotlin recovers comments that follow a dollar run which opens no interpolated string', async () => {
  const facts = await parse(lines(
    'context(project: Project)',
    'fun damaged() {',
    '  val c = $$\'x\' + "//"',
    '  // comment A',
    '  val d = 1 $$/* open',
    '  still comment */ + 1',
    '  // comment B',
    '}',
  ), 'Example.kts');
  assert.ok(recovery(facts));
  assert.equal(facts.commentLines, 2);
  assert.deepEqual(facts.codeLines, [1, 2, 3, 5, 6, 8]);
});

test('Kotlin recovers comment rows without counting delimiters inside literals or losing interpolation comments', async () => {
  const facts = await parse(lines(
    '#!/usr/bin/env kotlin',
    'fun retained() = 1',
    'context(project: Project)',
    'fun damaged() {',
    '  val raw = """',
    '  // raw string text',
    '  ${',
    '    /* comment inside interpolation',
    '',
    '       /* nested */ */',
    '    1',
    '  }',
    '  """',
    '  val escaped = "escaped \\" quote and // text"',
    '  val `a//b` = 1 // trailing comment',
    '  // entire comment line',
    '}',
  ), 'Example.kts');
  assert.ok(recovery(facts));
  assert.equal(facts.lines, 17);
  assert.equal(facts.commentLines, 5);
  assert.deepEqual(facts.codeLines, [2, 3, 4, 5, 6, 7, 11, 12, 13, 14, 15, 17]);
  assert.ok(facts.cyclomaticFunctions?.some(({ name, value }) => name === 'retained' && value === 1));
});

test('Kotlin clone hashes retain operators and normalize changed names and literals', async () => {
  const source = (name: string, variable: string, first: number, symbol = '+', comment = '') => [
    'fun ' + name + '(input: Int): Int {', ...(comment ? [comment, ''] : []),
    '  var ' + variable + ' = 0',
    ...Array.from({ length: 12 }, (_, index) => '  ' + variable + ' += input ' + symbol + ' ' + (first + index)),
    '  return ' + variable, '}', '',
  ].join('\n');
  const { original, formatted } = await compareClones(parse, 'kotlin-tokens/v1', candidates => candidates.find(item => item.start === 0), {
    original: source('first', 'total', 1), formatted: source('first', 'total', 1, '+', '  // note'),
    renamed: source('second', 'sum', 19), operator: source('first', 'total', 1, '*'),
  }, { exact: { formatted: true, renamed: false }, similar: { formatted: true, renamed: true, operator: false } });
  assert.deepEqual([original.line, original.endLine, original.codeLines], [1, 16, 16]);
  assert.deepEqual([formatted.endLine, formatted.codeLines], [18, 16]);
  const result = await parse(source('first', 'total', 1));
  assert.ok(result.clones?.candidates.some(item => item.start === 27 && item.line === 1 && item.nodes < original.nodes));
});

test('Kotlin clone hashes distinguish literal types from identifiers', async () => {
  const flags = (value: string) => ['fun flags() {', ...Array.from({ length: 13 }, (_, index) => '  val flag' + index + ' = ' + value),
    '}'].join('\n');
  await compareClones(parse, 'kotlin-tokens/v1', candidates => candidates.find(item => item.start === 0), {
    original: flags('true'), false: flags('false'), null: flags('null'), identifier: flags('flag'),
  }, { similar: { false: true, null: false, identifier: false } });
});
