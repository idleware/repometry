import assert from 'node:assert/strict';
import { test } from 'node:test';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import plugin from '@repometry/language-perl';
import { cases, compareClones, expectManifest, fixtureDirectory, inspectTree, lines, parser, providerOf } from './helpers/language.js';

const parse = parser(plugin, 'fixture.pl');

const damaged = lines(
  'package Demo;', 'class Worker {',
  '  method broken($value) { my $x = ); return $value; }',
  '  method good($flag) { return $flag ? 1 : 2; }', '}',
);

test('Perl selects only .pl and .pm and opts into declaration recovery', async () => {
  await expectManifest(plugin, { id: 'language-perl', tools: { 'tree-sitter-perl': '2.1.2' }, languages: [['perl', ['**/*.pl', '**/*.pm']]] });
  assert.match(plugin.create().operations[0]!.implementation!, /tree-sitter-root-recovery/);
});

const prefix = 'my $label = "🎛"; my $f = ';

cases('Perl', parse, [
  { name: 'parses .pm', source: 'sub f { return 1; }\n', path: 'example.pm', expect: { functions: 1 } },
  { name: 'leaves .t outside', source: 'sub f { return 1; }\n', path: 'example.t', rejects: { message: 'No grammar for example.t' } },
  {
    name: 'measures bodies, lexical signatures, anonymous methods and braced types',
    source: lines(
      'package Tool;', 'sub forward($x);', 'sub shaped ($one, $two = 2, @tail) {',
      '  my $f = sub ($x) { return $x if $x; return 0; };', '  return $f->($one);', '}',
      'sub prototyped($;$) { return $_[0]; }', 'sub Other::qualified { return 0; }',
      'class Counter {', '  method bump($v=1) { return $v; }', '  my $anon = method ($value) { return $value; };', '}',
      'role Display {', '  method to_text() { return "text"; }', '}',
    ),
    expect: {
      recovery: undefined, functions: 7, classes: 2,
      cyclomaticFunctions: [
        { name: 'shaped', line: 3, column: 1, value: 1 }, { line: 4, column: 11, value: 2 },
        { name: 'prototyped', line: 7, column: 1, value: 1 }, { name: 'Other::qualified', line: 8, column: 1, value: 1 },
        { name: 'Counter.bump', line: 10, column: 3, value: 1 }, { line: 11, column: 14, value: 1 },
        { name: 'Display.to_text', line: 14, column: 3, value: 1 },
      ],
      'function-parameters:value': [1, 3, 0, 0, 1, 1, 0],
      'return-statements:value': [2, 1, 1, 1, 1, 1, 1],
      'cognitiveFunctions:value': [0, 1, 0, 0, 0, 0, 0],
    },
  }, {
    name: 'measures chained alternatives, postfix control, catches and short circuits',
    source: lines(
      'sub route($a, $b, $c, @values) {', '  if ($a && ($b && $c) || $c) {',
      '    for my $item (@values) { return $item if $item; }', '  } elsif ($a and $b or $c) {',
      '    while ($a) { last; }', '  } else {', '    until ($a) { return 0; }', '  }',
      '  $a++ for @values;', '  $a++ while $b;',
      '  try { $a++; } catch ($error) { if ($error) { return 1; } } finally { if ($a) { $a++; } }',
      '  $a //= 1;', '  $b &&= 1;', '  $c ||= 2;', '  $a += $b // 0;', '  return $a ? $b : $c;', '}',
    ),
    expect: {
      recovery: undefined,
      cyclomaticFunctions: [{ name: 'route', line: 1, column: 1, value: 22 }],
      cognitiveFunctions: [{ name: 'route', line: 1, column: 1, value: 23 }],
      'boolean-logic:line,value': [[2, 3], [4, 2]], 'nested-control-flow:value': [3], 'return-statements:value': [4],
    },
  }, {
    name: 'reports POD as comment lines and keeps raw heredoc and data lines physical',
    source: [
      '# Intro', '=head1 Title', '', 'Text here', '', '=cut', '', 'my $text = <<"MARK";', '# literal text', 'MARK',
      prefix + 'sub ($x) { return $x; }; # Mixed', '__DATA__', 'literal data', '',
    ].join('\r\n'),
    expect: {
      recovery: undefined, commentLines: 6, codeLines: [8, 9, 10, 11, 12, 13],
      cyclomaticFunctions: [{ line: 11, column: [...prefix].length + 1, value: 1 }],
    },
  }, {
    name: 'recovery preserves an intact method under an omitted class', source: damaged, path: 'fixture.pm',
    expect: {
      recovery: { omitted: 2, reason: 'Unexpected syntax', location: 'line 3, column 35' },
      classes: 0, functions: 1, cyclomaticFunctions: [{ name: 'Worker.good', line: 4, column: 3, value: 2 }],
    },
  }, {
    name: 'recovery localizes an unsupported interpolated regex quantifier',
    source: lines(
      'sub affected($count) {', '  my $pattern = qr{ ^ (\\s{$count}) (.*) $ }x;', '  return $pattern;', '}',
      'sub nearby { return 1; }',
    ),
    expect: {
      recovery: { omitted: 1, reason: 'Unexpected syntax', location: 'line 2, column 36' },
      cyclomaticFunctions: [{ name: 'nearby', line: 5, column: 1, value: 1 }],
    },
  }, {
    name: 'exposes line facts without measured scopes', source: lines('# A note', 'sub broken($x) { return $x'),
    expect: {
      recovery: { omitted: 1, reason: 'Expected "}"', location: 'line 3, column 1' },
      functions: undefined, classes: undefined, clones: undefined, commentLines: 1, codeLines: [2],
    },
  },
  { name: 'still rejects invalid UTF-8', source: Uint8Array.of(0xff), rejects: { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' } },
]);

test('Perl clone fingerprints retain regex spelling while abstracting ordinary literals', async () => {
  const text = (name: string, first: number, regex = 'alpha', layout = false) => lines(
    `sub ${name}($input) {`, ...(layout ? ['  # A comment', ''] : []),
    `  my $compiled = qr{${regex}};`, '  my $value = 0;',
    ...Array.from({ length: 16 }, (_, index) => `  $value += ${layout ? ' ' : ''}${first + index} * $input;`),
    '  return $value;', '}',
  );
  const { original } = await compareClones(parse, 'perl-tokens/v1', candidates => candidates.find(item => item.start === 0), {
    original: text('gather', 1), formatted: text('gather', 1, 'alpha', true),
    renamed: text('collect', 19), regex: text('gather', 1, 'beta'),
  }, { exact: { formatted: true, renamed: false }, similar: { renamed: true, regex: false } });
  assert.deepEqual([original.line, original.endLine, original.codeLines], [1, 21, 21]);
});

test('Perl reports working-tree recovery and leaves .t outside the public selector', async t => {
  const directory = await fixtureDirectory(t, {
    'worker.pm': damaged,
    'script.pl': 'sub clean($x) { return $x; }\n',
    'ignored.t': 'sub ignored { return 1; }\n',
    'sample.js': 'export const sample = 1;\n',
  });
  const report = await inspectTree(directory, ['@repometry/language-perl']);
  assert.equal(report.status, 'complete');
  assert.deepEqual(report.scope, { files: 3, parsed: 3, recovered: 1 });
  assert.equal(providerOf(report, 'worker.pm'), 'language-perl/parse');
  assert.equal(providerOf(report, 'script.pl'), 'language-perl/parse');
  assert.equal(providerOf(report, 'ignored.t'), undefined);
  assert.equal(report.measurements.find(row => row.path === 'worker.pm' && row.definition === definitions.functions)?.value, 1);
  assert.deepEqual(report.diagnostics, [{ path: 'worker.pm', operation: 'source/recovered', state: 'partial',
    message: 'Unexpected syntax at line 3, column 35. Declarations omitted: 2.' }]);
});
