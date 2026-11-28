import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspect } from '@repometry/cli';
import { codeStructure } from '@repometry/core';
import type { CodeStructure, StructuralObservation } from '@repometry/core';
import { recoveredSyntax } from '@repometry/core/internal/model/code-structure.js';
import type { RecoveryDetails } from '@repometry/core/internal/model/code-structure.js';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import plugin, { perl } from '@repometry/language-perl';

const lines = (...source: string[]) => [...source, ''].join('\n');
const observations = (structure: CodeStructure, check: StructuralObservation['check']) =>
  structure.observations?.filter(row => row.check === check);
const values = (structure: CodeStructure, check: StructuralObservation['check']) =>
  observations(structure, check)?.map(({ value }) => value);

type NativeFacts = CodeStructure & { readonly [recoveredSyntax]?: RecoveryDetails };
async function parse(source: string | Uint8Array, path = 'fixture.pl'): Promise<NativeFacts> {
  const [operation] = plugin.create().operations;
  assert.ok(operation);
  const bytes = typeof source === 'string' ? Buffer.from(source) : source;
  const facts = await operation.execute({
    read: <T>(port: string) => {
      assert.equal(port, 'file');
      return { path, bytes } as T;
    },
    emitDiagnostic: assert.fail,
  });
  assert.ok(codeStructure.accepts(facts));
  return facts;
}

const damaged = lines(
  'package Demo;', 'class Worker {',
  '  method broken($value) { my $x = ); return $value; }',
  '  method good($flag) { return $flag ? 1 : 2; }', '}',
);

const regexDamage = lines(
  'sub affected($count) {', '  my $pattern = qr{ ^ (\\s{$count}) (.*) $ }x;', '  return $pattern;', '}',
  'sub nearby { return 1; }',
);

test('Perl selects only .pl and .pm and opts into declaration recovery', async () => {
  assert.equal(plugin.id, 'language-perl');
  assert.deepEqual(plugin.tools, { 'tree-sitter-perl': '2.1.2' });
  assert.deepEqual(plugin.languages?.map(({ id, include }) => [id, include]), [['perl', ['**/*.pl', '**/*.pm']]]);
  assert.equal(perl.recoverDeclarations, true);
  assert.equal((await parse('sub f { return 1; }\n', 'example.pm')).functions, 1);
  await assert.rejects(parse('sub f { return 1; }\n', 'example.t'), { message: 'No grammar for example.t' });
});

test('Perl measures bodies, lexical signatures, anonymous methods and braced types', async () => {
  const facts = await parse(lines(
    'package Tool;', 'sub forward($x);', 'sub shaped ($one, $two = 2, @tail) {',
    '  my $f = sub ($x) { return $x if $x; return 0; };', '  return $f->($one);', '}',
    'sub prototyped($;$) { return $_[0]; }', 'sub Other::qualified { return 0; }',
    'class Counter {', '  method bump($v=1) { return $v; }', '  my $anon = method ($value) { return $value; };', '}',
    'role Display {', '  method to_text() { return "text"; }', '}',
  ));
  assert.equal(facts[recoveredSyntax], undefined);
  assert.equal(facts.functions, 7);
  assert.equal(facts.classes, 2);
  assert.deepEqual(facts.cyclomaticFunctions, [
    { name: 'shaped', line: 3, column: 1, value: 1 }, { line: 4, column: 11, value: 2 },
    { name: 'prototyped', line: 7, column: 1, value: 1 }, { name: 'Other::qualified', line: 8, column: 1, value: 1 },
    { name: 'Counter.bump', line: 10, column: 3, value: 1 }, { line: 11, column: 14, value: 1 },
    { name: 'Display.to_text', line: 14, column: 3, value: 1 },
  ]);
  assert.deepEqual(values(facts, 'function-parameters'), [1, 3, 0, 0, 1, 1, 0]);
  assert.deepEqual(values(facts, 'return-statements'), [2, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(facts.cognitiveFunctions?.map(({ value }) => value), [0, 1, 0, 0, 0, 0, 0]);
});

test('Perl measures chained alternatives, postfix control, catches and short circuits', async () => {
  const facts = await parse(lines(
    'sub route($a, $b, $c, @values) {', '  if ($a && ($b && $c) || $c) {',
    '    for my $item (@values) { return $item if $item; }', '  } elsif ($a and $b or $c) {',
    '    while ($a) { last; }', '  } else {', '    until ($a) { return 0; }', '  }',
    '  $a++ for @values;', '  $a++ while $b;',
    '  try { $a++; } catch ($error) { if ($error) { return 1; } } finally { if ($a) { $a++; } }',
    '  $a //= 1;', '  $b &&= 1;', '  $c ||= 2;', '  $a += $b // 0;', '  return $a ? $b : $c;', '}',
  ));
  const position = { name: 'route', line: 1, column: 1 };
  assert.equal(facts[recoveredSyntax], undefined);
  assert.deepEqual(facts.cyclomaticFunctions, [{ ...position, value: 22 }]);
  assert.deepEqual(facts.cognitiveFunctions, [{ ...position, value: 23 }]);
  assert.deepEqual(observations(facts, 'boolean-logic')?.map(({ line, value }) => [line, value]), [[2, 3], [4, 2]]);
  assert.deepEqual(values(facts, 'nested-control-flow'), [3]);
  assert.deepEqual(values(facts, 'return-statements'), [4]);
});

test('Perl reports POD as comment lines and keeps raw heredoc and data lines physical', async () => {
  const prefix = 'my $label = "🎛"; my $f = ';
  const facts = await parse([
    '# Intro', '=head1 Title', '', 'Text here', '', '=cut', '', 'my $text = <<"MARK";', '# literal text', 'MARK',
    prefix + 'sub ($x) { return $x; }; # Mixed', '__DATA__', 'literal data', '',
  ].join('\r\n'));
  assert.equal(facts[recoveredSyntax], undefined);
  assert.equal(facts.commentLines, 6);
  assert.deepEqual(facts.codeLines, [8, 9, 10, 11, 12, 13]);
  assert.deepEqual(facts.cyclomaticFunctions, [{ line: 11, column: [...prefix].length + 1, value: 1 }]);
});

test('Perl clone fingerprints retain regex spelling while abstracting ordinary literals', async () => {
  const text = (name: string, first: number, regex = 'alpha', layout = false) => lines(
    `sub ${name}($input) {`, ...(layout ? ['  # A comment', ''] : []),
    `  my $compiled = qr{${regex}};`, '  my $value = 0;',
    ...Array.from({ length: 16 }, (_, index) => `  $value += ${layout ? ' ' : ''}${first + index} * $input;`),
    '  return $value;', '}',
  );
  const firstCandidate = async (source: string) => {
    const facts = await parse(source);
    assert.equal(facts.clones?.scheme, 'perl-tokens/v1');
    const first = facts.clones.candidates.find(item => item.start === 0);
    assert.ok(first);
    return first;
  };
  const a = await firstCandidate(text('gather', 1));
  const b = await firstCandidate(text('gather', 1, 'alpha', true));
  const c = await firstCandidate(text('collect', 19));
  const d = await firstCandidate(text('gather', 1, 'beta'));
  assert.deepEqual([a.line, a.endLine, a.codeLines], [1, 21, 21]);
  assert.equal(a.exact, b.exact);
  assert.notEqual(a.exact, c.exact);
  assert.equal(a.similar, c.similar);
  assert.notEqual(a.similar, d.similar);
});

test('Perl recovery preserves an intact method under an omitted class', async () => {
  const facts = await parse(damaged, 'fixture.pm');
  assert.deepEqual(facts[recoveredSyntax], { omitted: 2, reason: 'Unexpected syntax', location: 'line 3, column 35' });
  assert.equal(facts.classes, 0);
  assert.equal(facts.functions, 1);
  assert.deepEqual(facts.cyclomaticFunctions, [{ name: 'Worker.good', line: 4, column: 3, value: 2 }]);
});

test('Perl recovery localizes an unsupported interpolated regex quantifier', async () => {
  const facts = await parse(regexDamage);
  assert.deepEqual(facts[recoveredSyntax], { omitted: 1, reason: 'Unexpected syntax', location: 'line 2, column 36' });
  assert.deepEqual(facts.cyclomaticFunctions, [{ name: 'nearby', line: 5, column: 1, value: 1 }]);
});

test('Perl exposes line facts without measured scopes and still rejects invalid UTF-8', async () => {
  const facts = await parse(lines('# A note', 'sub broken($x) { return $x'));
  assert.deepEqual(facts[recoveredSyntax], { omitted: 1, reason: 'Expected "}"', location: 'line 3, column 1' });
  assert.equal(facts.functions, undefined);
  assert.equal(facts.classes, undefined);
  assert.equal(facts.clones, undefined);
  assert.equal(facts.commentLines, 1);
  assert.deepEqual(facts.codeLines, [2]);
  await assert.rejects(parse(Uint8Array.of(0xff)), { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' });
});

test('Perl reports working-tree recovery and leaves .t outside the public selector', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-perl-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await Promise.all([
    writeFile(join(directory, 'worker.pm'), damaged),
    writeFile(join(directory, 'script.pl'), 'sub clean($x) { return $x; }\n'),
    writeFile(join(directory, 'ignored.t'), 'sub ignored { return 1; }\n'),
    writeFile(join(directory, 'sample.js'), 'export const sample = 1;\n'),
  ]);
  const report = await inspect({ directory, output: join(directory, '.repometry'), source: { workingTree: true }, plugins: ['@repometry/language-perl'] });
  assert.equal(report.status, 'complete');
  assert.deepEqual(report.scope, { files: 3, parsed: 3, recovered: 1 });
  const provider = (path: string) => report.pluginData?.inventory?.find(file => file.path === path)?.provider;
  assert.equal(provider('worker.pm'), 'language-perl/parse');
  assert.equal(provider('script.pl'), 'language-perl/parse');
  assert.equal(provider('ignored.t'), undefined);
  assert.equal(report.measurements.find(row => row.path === 'worker.pm' && row.definition === definitions.functions)?.value, 1);
  assert.deepEqual(report.diagnostics, [{ path: 'worker.pm', operation: 'source/recovered', state: 'partial',
    message: 'Unexpected syntax at line 3, column 35. Declarations omitted: 2.' }]);
});
