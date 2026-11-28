import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspect } from '@repometry/cli';
import { codeStructure } from '@repometry/core';
import type { CodeStructure, StructuralObservation } from '@repometry/core';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import plugin, { r } from '@repometry/language-r';

const lines = (...source: string[]) => [...source, ''].join('\n');
const observations = (structure: CodeStructure, check: StructuralObservation['check']) =>
  structure.observations?.filter(row => row.check === check);
const values = (structure: CodeStructure, check: StructuralObservation['check']) =>
  observations(structure, check)?.map(({ value }) => value);

async function parse(source: string | Uint8Array, path = 'example.R'): Promise<CodeStructure> {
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

test('R selects both case-sensitive source suffixes with the pinned strict grammar', async () => {
  assert.equal(plugin.id, 'language-r');
  assert.deepEqual(plugin.tools, { 'tree-sitter-r': '1.3.0' });
  assert.deepEqual(plugin.languages?.map(({ id, include }) => [id, include]), [['r', ['**/*.r', '**/*.R']]]);
  assert.equal(r.recoverDeclarations, undefined);
  assert.equal((await parse('f <- function() NULL\n', 'example.r')).functions, 1);
  await assert.rejects(parse('f <- function() NULL\n', 'example.Rmd'), { message: 'No grammar for example.Rmd' });
});

test('R locates literal functions, names direct bindings and counts formal slots', async () => {
  const facts = await parse([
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
  ].join('\r\n'));
  assert.equal(facts.functions, 8);
  assert.equal(facts.classes, undefined);
  assert.deepEqual(facts.cyclomaticFunctions, [
    { name: 'outer', line: 1, column: 10, value: 1 },
    { name: 'outer.helper', line: 2, column: 13, value: 2 },
    { line: 3, column: 35, value: 1 },
    { line: 3, column: 50, value: 1 },
    { name: 'shifted', line: 6, column: 2, value: 1 },
    { name: 'promoted', line: 7, column: 2, value: 1 },
    { name: 'global', line: 8, column: 12, value: 1 },
    { name: '`empty?`', line: 9, column: 12, value: 1 },
  ]);
  assert.deepEqual(values(facts, 'function-parameters'), [1, 1, 1, 3, 1, 1, 1, 0]);
  assert.deepEqual(values(facts, 'return-statements'), [1, 0, 0, 1, 0, 0, 0, 0]);
  assert.deepEqual(facts.cognitiveFunctions?.map(({ value }) => value), [0, 1, 0, 0, 0, 0, 0, 0]);
});

test('R measures conditional chains, nested loops and short-circuit logic', async () => {
  const facts = await parse(lines(
    'route <- function(a, b, c, items) {',
    '  if (a && (b && c) || c) {', '    for (item in items) {', '      if (item) return(item)', '    }',
    '  } else if (a & b) {', '    while (a | b) break', '  } else {', '    repeat { next }', '  }',
    '  return(0)', '}',
    'nested <- function(flag) {', '  if (flag) 0 else { if (flag) 1 else 2 }', '}',
  ));
  assert.deepEqual(facts.cyclomaticFunctions, [
    { name: 'route', line: 1, column: 10, value: 10 }, { name: 'nested', line: 13, column: 11, value: 3 },
  ]);
  assert.deepEqual(facts.cognitiveFunctions?.map(({ value }) => value), [14, 5]);
  assert.deepEqual(values(facts, 'nested-control-flow'), [3, 2]);
  assert.deepEqual(observations(facts, 'boolean-logic')?.map(({ anchor, line, value }) => [anchor, line, value]), [['route', 2, 3]]);
  assert.deepEqual(values(facts, 'return-statements'), [2, 0]);
});

test('R leaves switch calls, vectorized conditionals and runtime classes outside structural inference', async () => {
  const facts = await parse(lines(
    'object <- R6Class("Counter", public = list(get = function() 1))',
    'opaque <- function(x) { switch(x, 0, 1); ifelse(x, 1, 2); base::return(1) }',
  ));
  assert.equal(facts.classes, undefined);
  assert.deepEqual(facts.cyclomaticFunctions?.map(({ name, value }) => [name, value]), [[undefined, 1], ['opaque', 1]]);
  assert.deepEqual(values(facts, 'return-statements'), [0, 0]);
});

test('R counts comments and retains comment-like raw string lines as code', async () => {
  const facts = await parse(lines(
    '# First comment', '', 'text <- r"--(', '# raw text', ')--"', 'n <- 1L # Inline', '# Last comment',
  ));
  assert.equal(facts.lines, 7);
  assert.equal(facts.commentLines, 2);
  assert.deepEqual(facts.codeLines, [3, 4, 5, 6]);
});

test('R clone tokens preserve operators and layout-independent exact text', async () => {
  const source = (name: string, first: number, op = '+', layout = false) => lines(
    `${name} <- function(input) {`, ...(layout ? ['  # A comment', ''] : []), '  total <- 0L',
    ...Array.from({ length: 18 }, (_, index) => `  total <- total ${op} ${layout ? ' ' : ''}${first + index}L * input`),
    '  return(total)', '}',
  );
  const candidate = async (text: string) => {
    const facts = await parse(text);
    assert.equal(facts.clones?.scheme, 'r-tokens/v1');
    assert.ok(facts.clones.candidates.some(item => item.start > 0));
    const matched = facts.clones.candidates.find(item => item.start === 0);
    assert.ok(matched);
    return matched;
  };
  const original = await candidate(source('sum_input', 1));
  const formatted = await candidate(source('sum_input', 1, '+', true));
  const renamed = await candidate(source('sum_other', 19));
  const changedOperator = await candidate(source('sum_input', 1, '-'));
  assert.deepEqual([original.line, original.endLine, original.codeLines], [1, 22, 22]);
  assert.deepEqual([formatted.endLine, formatted.codeLines], [24, 22]);
  assert.equal(original.exact, formatted.exact);
  assert.notEqual(original.exact, renamed.exact);
  assert.equal(original.similar, renamed.similar);
  assert.notEqual(original.similar, changedOperator.similar);
});

test('R grammar requires adjacent closing brackets for double indexing', async () => {
  const accepted = await parse('name[["value"]]\n');
  assert.deepEqual(accepted.codeLines, [1]);
  for (const separator of [' ', '\n', ' # comment\n']) {
    await assert.rejects(parse('name[["value"]' + separator + ']\n'), { name: 'SyntaxError', message: /line 1, column \d+/ });
  }
  await assert.rejects(parse(Uint8Array.of(0xff)), { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' });
});

test('R measures both suffixes through explicit public CLI configuration', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-r-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await Promise.all([
    writeFile(join(directory, 'main.R'), '# A fixture\nf <- function(flag) if (flag) 1 else 0\n'),
    writeFile(join(directory, 'other.r'), 'square <- \\(value) value * value\n'),
    writeFile(join(directory, 'example.Rmd'), '```{r}\nf <- function(flag) flag\n```\n'),
    writeFile(join(directory, 'sample.js'), 'export const example = 1;\n'),
  ]);
  const report = await inspect({ directory, output: join(directory, '.repometry'), source: { workingTree: true }, plugins: ['@repometry/language-r'] });
  assert.equal(report.status, 'complete');
  assert.deepEqual(report.scope, { files: 3, parsed: 3 });
  const provider = (path: string) => report.pluginData?.inventory?.find(file => file.path === path)?.provider;
  assert.equal(provider('main.R'), 'language-r/parse');
  assert.equal(provider('other.r'), 'language-r/parse');
  assert.equal(provider('example.Rmd'), undefined);
  const rows = report.measurements.filter(row => row.path === 'main.R');
  assert.equal(rows.find(row => row.definition === definitions.comments)?.value, 1);
  assert.equal(rows.find(row => row.definition === definitions.functions)?.value, 1);
  assert.equal(rows.find(row => row.definition === definitions.classes), undefined);
  assert.deepEqual(rows.find(row => row.definition === definitions.complexity), {
    definition: definitions.complexity, target: 'function', path: 'main.R', line: 2, column: 6, name: 'f', value: 2,
  });
});
