import assert from 'node:assert/strict';
import { test } from 'node:test';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import plugin from '@repometry/language-r';
import { cases, compareClones, expectManifest, fixtureDirectory, inspectTree, lines, parser, providerOf } from './helpers/language.js';

const parse = parser(plugin, 'example.R');

test('R selects both case-sensitive source suffixes with the pinned strict grammar', async () => {
  await expectManifest(plugin, { id: 'language-r', tools: { 'tree-sitter-r': '1.3.0' }, languages: [['r', ['**/*.r', '**/*.R']]] });
  assert.doesNotMatch(plugin.create().operations[0]!.implementation!, /tree-sitter-root-recovery/);
});

cases('R', parse, [
  { name: 'parses .r', source: 'f <- function() NULL\n', path: 'example.r', expect: { functions: 1 } },
  { name: 'leaves .Rmd outside', source: 'f <- function() NULL\n', path: 'example.Rmd', rejects: { message: 'No grammar for example.Rmd' } },
  {
    name: 'locates literal functions, names direct bindings and counts formal slots',
    source: [
      'outer <- function(x, fallback = 0L, ...) {',
      '  helper <- \\(y) { if (y > 0) return(y); y }',
      '  label <- "🎛"; callbacks <- list(function(a) a, \\(b) b)',
      '  return(helper(x))',
      '}',
      '(function(flag) { flag }) -> shifted',
      '(function(left) { left }) ->> promoted',
      'global <<- function(value) value',
      '`empty?` = function() {}',
      '',
    ].join('\r\n'),
    expect: {
      functions: 8, classes: undefined,
      cyclomaticFunctions: [
        { name: 'outer', line: 1, column: 10, value: 1 },
        { name: 'outer.helper', line: 2, column: 13, value: 2 },
        { line: 3, column: 35, value: 1 },
        { line: 3, column: 50, value: 1 },
        { name: 'shifted', line: 6, column: 2, value: 1 },
        { name: 'promoted', line: 7, column: 2, value: 1 },
        { name: 'global', line: 8, column: 12, value: 1 },
        { name: '`empty?`', line: 9, column: 12, value: 1 },
      ],
      'function-parameters:value': [1, 1, 1, 3, 1, 1, 1, 0],
      'return-statements:value': [1, 0, 0, 1, 0, 0, 0, 0],
      'cognitiveFunctions:value': [0, 1, 0, 0, 0, 0, 0, 0],
    },
  }, {
    name: 'measures conditional chains, nested loops and short-circuit logic',
    source: lines(
      'route <- function(a, b, c, items) {',
      '  if (a && (b && c) || c) {', '    for (item in items) {', '      if (item) return(item)', '    }',
      '  } else if (a & b) {', '    while (a | b) break', '  } else {', '    repeat { next }', '  }',
      '  return(0)', '}',
      'nested <- function(flag) {', '  if (flag) 0 else { if (flag) 1 else 2 }', '}',
    ),
    expect: {
      cyclomaticFunctions: [{ name: 'route', line: 1, column: 10, value: 10 }, { name: 'nested', line: 13, column: 11, value: 3 }],
      'cognitiveFunctions:value': [14, 5],
      'nested-control-flow:value': [3, 2],
      'boolean-logic:anchor,line,value': [['route', 2, 3]],
      'return-statements:value': [2, 0],
    },
  }, {
    name: 'leaves switch calls, vectorized conditionals and runtime classes outside structural inference',
    source: lines(
      'object <- R6Class("Counter", public = list(get = function() 1))',
      'opaque <- function(x) { switch(x, 0, 1); ifelse(x, 1, 2); base::return(1) }',
    ),
    expect: {
      classes: undefined, 'cyclomaticFunctions:name,value': [[undefined, 1], ['opaque', 1]], 'return-statements:value': [0, 0],
    },
  }, {
    name: 'counts comments and retains comment-like raw string lines as code',
    source: lines('# First comment', '', 'text <- r"--(', '# raw text', ')--"', 'n <- 1L # Inline', '# Last comment'),
    expect: { lines: 7, commentLines: 2, codeLines: [3, 4, 5, 6] },
  },
  { name: 'grammar accepts adjacent closing brackets for double indexing', source: 'name[["value"]]\n', expect: { codeLines: [1] } },
  ...[' ', '\n', ' # comment\n'].map(separator => ({
    name: 'grammar rejects double indexing brackets separated by ' + JSON.stringify(separator),
    source: 'name[["value"]' + separator + ']\n', rejects: { name: 'SyntaxError', message: /line 1, column \d+/ },
  })),
  { name: 'rejects invalid UTF-8', source: Uint8Array.of(0xff), rejects: { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' } },
]);

test('R clone tokens preserve operators and layout-independent exact text', async () => {
  const source = (name: string, first: number, op = '+', layout = false) => lines(
    `${name} <- function(input) {`, ...(layout ? ['  # A comment', ''] : []), '  total <- 0L',
    ...Array.from({ length: 18 }, (_, index) => `  total <- total ${op} ${layout ? ' ' : ''}${first + index}L * input`),
    '  return(total)', '}',
  );
  const { original, formatted } = await compareClones(parse, 'r-tokens/v1', candidates => {
    assert.ok(candidates.some(item => item.start > 0));
    return candidates.find(item => item.start === 0);
  }, {
    original: source('sum_input', 1), formatted: source('sum_input', 1, '+', true),
    renamed: source('sum_other', 19), operator: source('sum_input', 1, '-'),
  }, { exact: { formatted: true, renamed: false }, similar: { renamed: true, operator: false } });
  assert.deepEqual([original.line, original.endLine, original.codeLines], [1, 22, 22]);
  assert.deepEqual([formatted.endLine, formatted.codeLines], [24, 22]);
});

test('R measures both suffixes through explicit public CLI configuration', async t => {
  const directory = await fixtureDirectory(t, {
    'main.R': '# A fixture\nf <- function(flag) if (flag) 1 else 0\n',
    'other.r': 'square <- \\(value) value * value\n',
    'example.Rmd': '```{r}\nf <- function(flag) flag\n```\n',
    'sample.js': 'export const example = 1;\n',
  });
  const report = await inspectTree(directory, ['@repometry/language-r']);
  assert.equal(report.status, 'complete');
  assert.deepEqual(report.scope, { files: 3, parsed: 3 });
  assert.equal(providerOf(report, 'main.R'), 'language-r/parse');
  assert.equal(providerOf(report, 'other.r'), 'language-r/parse');
  assert.equal(providerOf(report, 'example.Rmd'), undefined);
  const rows = report.measurements.filter(row => row.path === 'main.R');
  assert.equal(rows.find(row => row.definition === definitions.comments)?.value, 1);
  assert.equal(rows.find(row => row.definition === definitions.functions)?.value, 1);
  assert.equal(rows.find(row => row.definition === definitions.classes), undefined);
  assert.deepEqual(rows.find(row => row.definition === definitions.complexity), {
    definition: definitions.complexity, target: 'function', path: 'main.R', line: 2, column: 6, name: 'f', value: 2,
  });
});
