import assert from 'node:assert/strict';
import { test } from 'node:test';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import plugin from '@repometry/language-hcl';
import { cases, compareClones, fixtureDirectory, inspectTree, metricsOf, parser, providerOf, writeFiles } from './helpers/language.js';

const blocks = 'repometry.hcl-blocks/v1';
const parse = parser(plugin, 'main.tf');

test('HCL declares its native suffixes, line and clone measures, and source colours', () => {
  assert.equal(plugin.id, 'language-hcl');
  assert.deepEqual(plugin.tools, { '@tree-sitter-grammars/tree-sitter-hcl': '1.2.0' });
  assert.deepEqual(plugin.languages, [{
    id: 'hcl', label: 'HCL', color: '#844fba', include: ['**/*.tf', '**/*.tfvars', '**/*.hcl'],
    measures: ['codeLines', 'commentLines', 'duplication'],
    syntax: { lineComments: ['#', '//'], strings: [{ quote: '"' }], keywords: ['true', 'false', 'null'] },
  }]);
  assert.deepEqual(plugin.languages?.[0]?.include.map(pattern => pattern.slice(4)), ['.tf', '.tfvars', '.hcl']);
});

const settings = (indent: string) => Array.from({ length: 18 }, (_, index) => indent + 'setting' + index + ' = true');

cases('HCL', parse, [{
  name: 'counts physical, comment and code lines without treating heredoc text as comments',
  source: [
    '# HCL settings', '', 'resource "demo" "item" { // an inline note', '  /* multiline',
    '     note */', '  title = "not // or # a comment"', '  count = 1 # inline note',
    '  content = <<-EOT', '    # literal content', '    /* still literal', '  EOT', '}', '',
  ].join('\r\n'),
  expect: {
    lines: 12, commentLines: 3, codeLines: [3, 6, 7, 8, 9, 10, 11, 12], declarations: 1,
    functions: undefined, classes: undefined, cognitiveComplexity: undefined,
    cyclomaticFunctions: undefined, cognitiveFunctions: undefined, observations: undefined,
  },
}, {
  name: 'counts named and unlabeled blocks, including nested blocks',
  source: [
    'resource "demo" "item" {', '  config = { value = 1 }', '  lifecycle {',
    '    precondition {', '      condition = true', '      error_message = "invalid"', '    }', '  }', '}',
    'locals {', '  result = [for number in [1, 2] : number if number > 1]', '}', '',
  ].join('\n'),
  expect: { declarations: 4 },
},
{ name: 'preserves zero blocks in variables', source: 'config = { value = 1 }\n', path: 'local.tfvars', expect: { declarations: 0 } },
{ name: 'preserves zero blocks in an empty file', source: '', path: 'empty.hcl', expect: { declarations: 0 } },
{ name: 'counts blocks in a Packer file', source: 'source "example" "test" {}\n', path: 'configuration.pkr.hcl', expect: { declarations: 1 } },
{
  name: 'finds no clones in a short block', source: 'resource "demo" "item" {}\n', path: 'short.tf', expect: { 'clones:candidates': [] },
}, {
  name: 'keeps nested declaration clone ranges',
  source: ['resource "demo" "item" {', '  lifecycle {', ...settings('    '), '  }', '}', ''].join('\n'),
  then: ({ clones }) => {
    assert.ok(clones?.candidates.some(item => item.line === 1 && item.endLine === 22));
    assert.ok(clones?.candidates.some(item => item.line === 2 && item.endLine === 21));
  },
},
{ name: 'rejects incomplete native syntax', source: 'resource "demo" "item" {\n', path: 'broken.tf',
  rejects: { name: 'SyntaxError', message: /line [12], column [0-9]+/ } },
{ name: 'keeps JSON outside its selectors', source: '{}\n', path: 'settings.tf.json', rejects: { message: 'No grammar for settings.tf.json' } },
{ name: 'counts blocks in a test file', source: 'run "valid" {\n  command = plan\n}\n', path: 'config.tftest.hcl', expect: { declarations: 1 } },
]);

test('HCL fingerprints a named block and its body without erasing declaration kinds or keys', async () => {
  const source = (name: string, first: number, kind = 'resource', key = 'setting', formatted = false) => [
    kind + ' "demo" "' + name + '" {',
    ...(formatted ? ['  # An inline explanation.', ''] : []),
    ...Array.from({ length: 18 }, (_, index) => '  ' + key + index + (formatted ? '  = ' : ' = ') + (first + index)),
    '}', '',
  ].join('\n');
  const { original, formatted } = await compareClones(parse, 'hcl-tokens/v1', candidates => candidates.find(item => item.start === 0), {
    original: source('before', 1), formatted: source('before', 1, 'resource', 'setting', true),
    renamed: source('after', 19), kind: source('before', 1, 'data'), key: source('before', 1, 'resource', 'other'),
  }, { exact: { formatted: true, renamed: false }, similar: { formatted: true, renamed: true, kind: false, key: false } });
  assert.deepEqual([original.line, original.endLine, original.codeLines, original.nodes], [1, 20, 20, 59]);
  assert.deepEqual([formatted.endLine, formatted.codeLines], [22, 20]);
  const { clones } = await parse(source('before', 1));
  assert.ok(clones?.candidates.some(item => item.line === 2 && item.endLine === 19 && item.nodes === 54));
});

test('HCL persists the block metric with line counts and clones, leaving conventional function metrics absent', async t => {
  const directory = await fixtureDirectory(t, { 'script.js': 'const sample = 1;\n' });
  const withoutHcl = await inspectTree(directory, ['@repometry/language-hcl']);
  assert.equal(withoutHcl.definitions[blocks], undefined);
  assert.ok(!withoutHcl.pluginData?.metrics?.some(metric => metric.id === blocks));
  const copy = ['resource "demo" "copy" {', ...settings('  '), '}', ''].join('\n');
  await writeFiles(directory, {
    '.release/.nested/inputs.tfvars': 'active = true\n', 'main.tf': '# Configuration\n' + copy,
    'other.hcl': copy, 'main.tf.json': '{}\n',
  });
  const report = await inspectTree(directory, ['@repometry/language-hcl']);
  assert.equal(report.status, 'complete');
  assert.deepEqual(report.scope, { files: 4, parsed: 4 });
  assert.deepEqual(report.measurements.filter(row => row.definition === blocks).map(({ path, value }) => [path, value]), [
    ['.release/.nested/inputs.tfvars', 0], ['main.tf', 1], ['other.hcl', 1],
  ]);
  assert.deepEqual(report.pluginData?.metrics?.find(metric => metric.id === blocks), {
    id: blocks, label: 'HCL blocks', unit: 'count', scope: 'file', aggregate: 'sum', better: 'none', group: 'Size',
    description: 'Block declarations in HCL, including nested blocks.',
  });
  const values = metricsOf(report, 'main.tf');
  assert.equal(values[definitions.lines], 21);
  assert.equal(values[definitions.codeLines], 20);
  assert.equal(values[definitions.comments], 1);
  assert.equal(values[definitions.duplicatedLines], 20);
  assert.equal(values[definitions.functions], undefined);
  assert.equal(values[definitions.classes], undefined);
  assert.equal(values[definitions.complexity], undefined);
  assert.equal(values[definitions.cognitiveComplexity], undefined);
  assert.ok(report.findings?.some(finding => finding.category === 'duplication' && finding.path === 'main.tf'));
  assert.equal(providerOf(report, 'main.tf.json'), undefined);
});
