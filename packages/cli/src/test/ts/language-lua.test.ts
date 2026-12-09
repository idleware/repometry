import assert from 'node:assert/strict';
import { test } from 'node:test';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import plugin from '@repometry/language-lua';
import {
  cases, compareClones, expectManifest, fixtureDirectory, flowCases, inspectTree, lines, metricsOf, parser, providerOf,
} from './helpers/language.js';

const parse = parser(plugin, 'example.lua');

test('Lua declares the .lua suffix and its grammar version', async () => {
  await expectManifest(plugin, { id: 'language-lua', tools: { '@tree-sitter-grammars/tree-sitter-lua': '0.5.0' },
    languages: [['lua', ['**/*.lua']]] });
  assert.ok(plugin.languages?.[0]?.syntax?.lineComments?.includes('--'));
});

const flows = [
  ['if and elseif', ['if first then', '  use_first()', 'elseif second then', '  use_second()',
    'elseif third then', '  use_third()', 'else', '  fallback()', 'end'], 4, 4, 1],
  ['a loop in the final alternative', ['if first then use_first() elseif second then use_second() else',
    '  while ready do work() end', 'end'], 4, 5, 2],
  ['numeric and generic for and repeat', ['for index = 1, 3 do', '  for key, value in pairs(values) do',
    '    repeat', '      work()', '    until done', '  end', 'end'], 4, 6, 3],
  ['while and break', ['while ready do', '  if done then break end', 'end'], 3, 3, 2],
  ['a lexical do block', ['do if ready then work() end end'], 2, 1, 1],
  ['a labeled goto', ['goto done', '::done::', 'return 1'], 1, 1, 0],
] as const;

cases('Lua', parse, [{
  name: 'qualifies named scopes, locates anonymous functions, and counts varargs and returns',
  source: [
    'local function top(value, ...)', '  local function inner(keep)', '    if keep then return value end',
    '    return nil', '  end', '  local text = "🎛"; local callback = function(ignored) return ignored end',
    '  return inner(value), callback', 'end', 'function lib . network : connect(port, ...opts)', '  return port', 'end',
    'global function published() end', 'function p . audit() end', '',
  ].join('\r\n'),
  expect: {
    functions: 6, classes: undefined,
    cyclomaticFunctions: [
      { name: 'top', line: 1, column: 1, value: 1 },
      { name: 'top.inner', line: 2, column: 3, value: 2 },
      { line: 6, column: 38, value: 1 },
      { name: 'lib.network:connect', line: 9, column: 1, value: 1 },
      { name: 'published', line: 12, column: 1, value: 1 },
      { name: 'p.audit', line: 13, column: 1, value: 1 },
    ],
    'function-parameters': [
      ['top.inner', 2, 5, 1], ['top.(anonymous)', 6, 6, 1], ['top', 1, 8, 2],
      ['lib.network:connect', 9, 11, 2], ['published', 12, 12, 0], ['p.audit', 13, 13, 0],
    ],
    'return-statements': [
      ['top.inner', 2, 5, 2], ['top.(anonymous)', 6, 6, 1], ['top', 1, 8, 1],
      ['lib.network:connect', 9, 11, 1], ['published', 12, 12, 0], ['p.audit', 13, 13, 0],
    ],
    'cognitiveFunctions:value': [0, 1, 0, 0, 0, 0],
  },
},
...flowCases('run_job', body => lines('function run_job()', ...body, 'end'), flows), {
  name: 'locates grouped boolean expressions and nested control flow',
  source: [
    'function route(a, b, c, d)', '  if (a and b) and c or d then', '    while a or (b and c) do',
    '      return d', '    end', '  end', 'end', 'if delayed then fallback() end', '',
  ].join('\n'),
  expect: {
    cyclomaticFunctions: [{ name: 'route', line: 1, column: 1, value: 8 }],
    cognitiveFunctions: [{ name: 'route', line: 1, column: 1, value: 7 }],
    cognitiveComplexity: 8,
    'boolean-logic': [['route', 2, 2, 3], ['route', 3, 3, 2]],
    'nested-control-flow': [['route', 3, 5, 2], [undefined, 8, 8, 1]],
  },
}, {
  name: 'counts a shebang and long comments and retains long strings as code',
  source: [
    '#!/usr/bin/env lua', '-- A note', '--[=[', '', 'Long comment', ']=]', '',
    'local text = [=[', '-- This is string content', ']=] -- An inline comment',
    'local number = 1 -- Another inline comment', '',
  ].join('\r\n'),
  expect: { lines: 11, commentLines: 6, codeLines: [8, 9, 10, 11], functions: 0 },
}, {
  name: 'measures clones of tables',
  source: ['local values = {', ...Array.from({ length: 18 }, (_, index) => '  field' + index + ' = "sample",'), '}', ''].join('\n'),
  then: table => assert.ok(table.clones?.candidates.some(item => item.start === 'local values = '.length && item.endLine === 20)),
},
{ name: 'finds no clones in a short function', source: 'function short() return 1 end\n', expect: { 'clones:candidates': [] } },
{ name: 'rejects an incomplete function', source: 'function broken(value)\n  return value',
  rejects: { name: 'SyntaxError', message: /line [12], column [0-9]+/ } },
{ name: 'keeps Luau outside its selector', source: 'local value = 1\n', path: 'example.luau',
  rejects: { message: 'No grammar for example.luau' } },
]);

test('Lua measures clones of function declarations and bodies', async () => {
  const source = (name: string, variable: string, first: number, operator = '+', formatted = false) => [
    'local function ' + name + '(subject)', ...(formatted ? ['  -- A note', ''] : []), '  local ' + variable + ' = 0',
    ...Array.from({ length: 18 }, (_, index) => '  ' + variable + ' = ' + variable
      + (formatted ? '  ' : ' ') + operator + ' subject * ' + (first + index)),
    '  return ' + variable, 'end', '',
  ].join('\n');
  const { original, formatted } = await compareClones(parse, 'lua-tokens/v1', candidates => candidates.find(item => item.start === 0), {
    original: source('first', 'total', 1), formatted: source('first', 'total', 1, '+', true),
    renamed: source('second', 'sum', 19), operator: source('first', 'total', 1, '-'),
  }, { exact: { formatted: true, renamed: false }, similar: { formatted: true, renamed: true, operator: false } });
  assert.deepEqual([original.line, original.endLine, original.codeLines], [1, 22, 22]);
  assert.deepEqual([formatted.endLine, formatted.codeLines], [24, 22]);
  const { clones } = await parse(source('first', 'total', 1));
  assert.ok(clones?.candidates.some(item => item.line === 2 && item.endLine === 21));
});

test('Lua facts reach reports when the official manifest is registered', async t => {
  const directory = await fixtureDirectory(t, {
    'main.lua': ['-- Example', 'local function choose(flag)', '  if flag then return 1 end', '  return 0', 'end', ''].join('\n'),
    'other.luau': 'local value = 1\n',
    'script.js': 'const sample = 1;\n',
  });
  const report = await inspectTree(directory, [plugin]);
  assert.equal(report.status, 'complete');
  assert.deepEqual(report.scope, { files: 2, parsed: 2 });
  assert.equal(providerOf(report, 'main.lua'), 'language-lua/parse');
  assert.equal(providerOf(report, 'other.luau'), undefined);
  const values = metricsOf(report, 'main.lua');
  assert.equal(values[definitions.lines], 5);
  assert.equal(values[definitions.codeLines], 4);
  assert.equal(values[definitions.comments], 1);
  assert.equal(values[definitions.functions], 1);
  assert.equal(values[definitions.cognitiveComplexity], 1);
  assert.equal(values[definitions.classes], undefined);
  assert.deepEqual(report.measurements.find(row => row.path === 'main.lua' && row.definition === definitions.complexity), {
    definition: definitions.complexity, target: 'function', path: 'main.lua',
    line: 2, column: 1, name: 'choose', value: 2,
  });
});
