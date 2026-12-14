import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import plugin from '@repometry/language-csharp';
import { readReport } from '@repometry/report/internal/json/validation/report.js';
import { cases, fixtureDirectory, parser } from './helpers/language.js';
import { defaultCli } from './helpers/wasm-plugin.js';

const source = [
  '// File header',
  'class Fixture {',
  '  static int Wrong(int value) {',
  '    // Kept in the whole-file comment count',
  '    if (value > ) return 1;',
  '    return 0;',
  '  }',
  '  static int Nearby(int value) {',
  '    return value > 0 ? value : 0;',
  '  }',
  '}',
].join('\n');

const parse = parser(plugin, 'Fixture.cs');

const errorAncestor = [
  '#if FEATURE', 'namespace A {', '#else', 'namespace B {', '#endif',
  '// Comments still count below the parser error.', 'class Fixture { int Neighbor() => 1; }', '}',
].join('\n');

const body = Array.from({ length: 14 }, (_, index) => '    value = value + ' + index + ';');

cases('C#', parse, [{
  name: 'measures async identifiers and controls against async declarations',
  source: [
    'class Example {',
    '  int Measure(bool async) { var copy = async; return copy ? 1 : 0; }',
    '  int Local() { bool async = true; return async ? 1 : 0; }',
    '  async Task<int> AwaitValue(Task<int> value) => await value;',
    '  void Controls() {',
    '    var lambda = async (Task<int> value) => await value;',
    '    Func<Task<int>, Task<int>> method = async delegate (Task<int> value) { return await value; };',
    '  }',
    '}',
  ].join('\n'),
  expect: {
    functions: 6,
    'cyclomaticFunctions:name,line,value': [
      ['Example.Measure', 2, 2], ['Example.Local', 3, 2], ['Example.AwaitValue', 4, 1],
      ['Example.Controls', 5, 1], [undefined, 6, 1], [undefined, 7, 1],
    ],
    recovery: undefined,
  },
}, {
  name: 'names properties, indexers and accessors after their owner and counts indexer parameters',
  source: [
    'class P {',
    '  public int Size { get => 1; set { x = value; } }',
    '  public int Lazy => 2;',
    '  public int Auto { get; set; }',
    '  public int this[int i, int j] { get { return i; } set { } }',
    '  public int this[int i] => i;',
    '}',
  ].join('\n'),
  expect: {
    'cyclomaticFunctions:name,line,column': [
      ['P.Size.get', 2, 21], ['P.Size.set', 2, 31], ['P.Lazy.get', 3, 3],
      ['P.this.get', 5, 35], ['P.this.set', 5, 53], ['P.this.get', 6, 3],
    ],
    'function-parameters:anchor,line,value': [
      ['P.Size.get', 2, 0], ['P.Size.set', 2, 0], ['P.Lazy.get', 3, 0],
      ['P.this.get', 5, 2], ['P.this.set', 5, 2], ['P.this.get', 6, 1],
    ],
  },
}, {
  name: 'names operators after their symbol or conversion type and destructors with a tilde',
  source: [
    'class P {',
    '  public static P operator +(P a, P b) { return a; }',
    '  public static explicit operator int(P a) { return 1; }',
    '  ~P() { }',
    '}',
  ].join('\n'),
  expect: {
    'cyclomaticFunctions:name': ['P.operator +', 'P.operator int', 'P.~P'],
    'function-parameters:anchor,value': [['P.operator +', 2], ['P.operator int', 1], ['P.~P', 0]],
  },
}, {
  name: 'counts a switch expression arm unless it is a discard or a var pattern',
  source: [
    'class P {',
    '  int M(int x) { return x switch { 1 => 1, _ => 0 }; }',
    '  int N(int x) { return x switch { var z => 1, int q => 2, { } => 3 }; }',
    '}',
  ].join('\n'),
  expect: { 'cyclomaticFunctions:name,value': [['P.M', 2], ['P.N', 3]] },
}, {
  name: 'counts the decisions of every conditional-compilation arm of a method body',
  source: [
    'class P {',
    '  int F(int x)', '#if A', '  { return 1; }', '#elif B', '  { if (x > 0) return 3; return 4; }',
    '#else', '  { while (x > 0) x--; return 2; }', '#endif',
    '  int H(int x)', '#if A', '  => x > 0 ? 1 : 2;', '#else', '  => x < 0 ? 3 : 4;', '#endif',
    '}',
  ].join('\n'),
  expect: { 'cyclomaticFunctions:name,line,value': [['P.F', 2, 3], ['P.H', 10, 3]] },
}, {
  name: 'counts an else branch that lives inside a conditional-compilation arm',
  source: [
    'class P {',
    '  int G(int x) {', '    if (x > 0)', '      return 1;',
    '#if A', '    else if (x < 0) return 2;', '#elif B', '    // note', '    else { if (x == 3) return 5; }',
    '#else', '    else return 3;', '#endif',
    '    return 0;', '  }',
    '}',
  ].join('\n'),
  expect: { 'cyclomaticFunctions:name,value': [['P.G', 4]] },
}, {
  name: 'does not take a conditional-compilation arm without a block for the body of a local function',
  source: ['class P {', '  void F() {', '    void Local()', '#if Z', '    ;', '#endif', '  }', '}'].join('\n'),
  expect: { functions: 1, 'cyclomaticFunctions:name': ['P.F'] },
}, {
  name: 'recovers lines without measuring declarations enclosed by an error ancestor', source: errorAncestor,
  expect: {
    lines: 8, commentLines: 1, codeLines: [1, 2, 3, 4, 5, 7, 8], functions: undefined, classes: undefined, clones: undefined,
  },
}, {
  name: 'omits declarations next to a missing token', source: 'class Example { int[] field = {1}int Candidate() => 3; }',
  expect: { functions: undefined },
}, {
  name: 'omits declarations next to an adjacent swallowed attribute',
  source: [
    'class Example {', '[A(1),', '#if FEATURE', 'A(2),', '#endif',
    'A(3)]static int Candidate() => 1;', 'int Neighbor() => 2;', '}',
  ].join('\n'),
  expect: { classes: 0, cyclomaticFunctions: [{ name: 'Example.Neighbor', line: 7, column: 1, value: 1 }] },
}, {
  name: 'fingerprints a clean method in a damaged class',
  source: ['class Example {', '  int Wrong() { int x = ; return 0; }',
    '  int Nearby(int value) {', ...body, '    return value;', '  }', '}'].join('\n'),
  expect: { functions: 1, classes: 0 },
  then: ({ clones }) => {
    assert.ok(clones?.candidates.some(candidate => candidate.line === 3 && candidate.endLine === 19));
    assert.ok(clones?.candidates.every(candidate => candidate.line >= 3));
  },
}]);

test('C# is opt-in except in @repometry/all, and saved recovery diagnostics do not fail an inspection', async t => {
  const directory = await fixtureDirectory(t, {
    'main.js': 'export const sample = 1;\n', 'Fixture.cs': source,
    '.repometry.json': JSON.stringify({ plugins: ['@repometry/language-csharp'] }),
  });
  const store = join(directory, '.repometry');
  const config = join(directory, '.repometry.json');
  const run = (binary: string, ...args: string[]) => spawnSync(process.execPath, [binary, ...args,
    '--repo', directory, '--store', store], { encoding: 'utf8' });
  const entry = findPackageJSON('@repometry/all', import.meta.url);
  assert.ok(entry);
  const all = fileURLToPath(new URL('target/main/ts/cli/main.js', pathToFileURL(entry)));
  const slim = run(defaultCli, 'analyze', '--working-tree', '--no-config');
  assert.equal(slim.status, 0, slim.stderr);
  assert.deepEqual(JSON.parse(slim.stdout).scope, { files: 1, parsed: 1 });
  assert.match(slim.stderr, /@repometry\/language-csharp/);
  // @repometry/all carries every official plugin, so it parses C# with no config.
  const everything = run(all, 'analyze', '--working-tree', '--no-config');
  assert.equal(everything.status, 0, everything.stderr);
  assert.deepEqual(JSON.parse(everything.stdout).scope, { files: 2, parsed: 2, recovered: 1 });
  assert.doesNotMatch(everything.stderr, /@repometry\/language-csharp/);
  const inspected = run(defaultCli, 'analyze', '--working-tree', '--config', config);
  assert.equal(inspected.status, 0, inspected.stderr);
  const result = JSON.parse(inspected.stdout);
  assert.equal(result.status, 'complete');
  assert.deepEqual(result.scope, { files: 2, parsed: 2, recovered: 1 });
  const displayed = run(defaultCli, 'show', result.subject.id);
  assert.equal(displayed.status, 0, displayed.stderr);
  const report = readReport(JSON.parse(displayed.stdout));
  assert.deepEqual(report.scope, result.scope);
  assert.equal(report.status, 'complete');
  assert.equal(report.diagnostics.length, 1);
  assert.equal(report.diagnostics[0]!.operation, 'source/recovered');
  assert.equal(report.diagnostics[0]!.path, 'Fixture.cs');
  assert.match(report.diagnostics[0]!.message, /line 5, column \d+\. Declarations omitted: 2\./);
  const own = report.measurements.filter(row => row.path === 'Fixture.cs');
  assert.equal(own.find(row => row.definition === definitions.comments)?.value, 2);
  assert.deepEqual(own.filter(row => row.definition === definitions.complexity && row.target === 'function')
    .map(({ name, line, column, value }) => [name, line, column, value]), [['Fixture.Nearby', 8, 3, 2]]);

  await writeFile(join(directory, 'LinesOnly.cs'), errorAncestor);
  const linesOnly = run(defaultCli, 'analyze', '--working-tree', '--config', config);
  assert.equal(linesOnly.status, 0, linesOnly.stderr);
  const complete = JSON.parse(linesOnly.stdout);
  assert.deepEqual(complete.scope, { files: 3, parsed: 3, recovered: 2 });
  const saved = run(defaultCli, 'show', complete.subject.id);
  assert.equal(saved.status, 0, saved.stderr);
  const savedReport = readReport(JSON.parse(saved.stdout));
  assert.equal(savedReport.status, 'complete');
  assert.match(savedReport.diagnostics.find(row => row.path === 'LinesOnly.cs')!.message, /No declarations could be measured\./);

  await writeFile(join(directory, 'InvalidEncoding.cs'), Buffer.from([0x2f, 0x2f, 0x20, 0xff]));
  const invalid = run(defaultCli, 'analyze', '--working-tree', '--config', config);
  assert.equal(invalid.status, 2, invalid.stderr);
  assert.equal(JSON.parse(invalid.stdout).status, 'partial');
  assert.deepEqual(JSON.parse(invalid.stdout).scope, { files: 4, parsed: 3, recovered: 2 });
});

test('reanalyzing a commit preserves its recovery notice and recovered count', async t => {
  const directory = await fixtureDirectory(t, {
    'Fixture.cs': errorAncestor, 'fixture.config.json': JSON.stringify({ plugins: ['@repometry/language-csharp'] }),
  });
  const config = join(directory, 'fixture.config.json');
  const store = join(directory, '.repometry');
  for (const args of [['init'], ['add', 'Fixture.cs'], ['commit', '-m', 'Recovery fixture']]) {
    const git = spawnSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', ...args], { cwd: directory, encoding: 'utf8' });
    assert.equal(git.status, 0, git.stderr);
  }
  const run = (...args: string[]) => spawnSync(process.execPath, [defaultCli, ...args, '--repo', directory, '--store', store],
    { encoding: 'utf8', env: { ...process.env, REPOMETRY_CACHE_DIR: join(directory, 'cache') } });
  const reports = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = run('analyze', 'HEAD', '--config', config);
    assert.equal(result.status, 0, result.stderr);
    const analysis = JSON.parse(result.stdout);
    assert.deepEqual(analysis.scope, { files: 1, parsed: 1, recovered: 1 });
    const saved = run('show', analysis.subject.id);
    assert.equal(saved.status, 0, saved.stderr);
    const report = readReport(JSON.parse(saved.stdout));
    assert.equal(report.diagnostics.length, 1);
    assert.equal(report.status, 'complete');
    reports.push(report);
  }
  assert.deepEqual(reports[0]!.subject, reports[1]!.subject);
  assert.deepEqual(reports[0]!.diagnostics, reports[1]!.diagnostics);
});
