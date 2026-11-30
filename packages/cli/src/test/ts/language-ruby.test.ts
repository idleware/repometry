import assert from 'node:assert/strict';
import { test } from 'node:test';
import plugin from '@repometry/language-ruby';
import type { Case } from './helpers/language.js';
import { cases, compareClones, flowCases, parser } from './helpers/language.js';

const parse = parser(plugin, 'example.rb');

const flows = [
  ['if and elsif', ['if first', '  use_first', 'elsif second', '  use_second',
    'elsif third', '  use_third', 'else', '  fallback', 'end'], 4, 4, 1],
  ['a loop in the final alternative', ['if first', '  use_first', 'elsif second', '  use_second',
    'else', '  while ready', '    work', '  end', 'end'], 4, 5, 2],
  ['unless', ['unless ready', '  wait', 'else', '  work', 'end'], 2, 2, 1],
  ['nested for, while and until', ['for job in jobs', '  while ready', '    until done', '      job.run',
    '    end', '  end', 'end'], 4, 6, 3],
  ['case and when', ['case kind', 'when :hot, :warm', '  heat', 'when :cold', '  chill', 'else', '  rest', 'end'], 3, 1, 1],
  ['case matching and guards', ['case value', 'in [first] if ready', '  use(first)',
    'in {last:} unless paused', '  use(last)', 'else', '  stop', 'end'], 5, 1, 1],
  ['a loop in a case fallback', ['case kind', 'when :hot', '  heat', 'else', '  while ready', '    work',
    '  end', 'end'], 3, 3, 2],
  ['a branch in a pattern matching fallback', ['case value', 'in [first]', '  use(first)', 'else',
    '  if ready', '    work', '  end', 'end'], 3, 3, 2],
  ['rescue clauses', ['begin', '  work', 'rescue IOError', '  retry_job', 'rescue TypeError, ArgumentError',
    '  fail_job', 'else', '  finish', 'ensure', '  close', 'end'], 3, 3, 1],
  ['ternary', ['ready ? here : there'], 2, 1, 1],
  ['if modifier', ['work if ready'], 2, 1, 1],
  ['unless modifier', ['wait unless ready'], 2, 1, 1],
  ['while modifier', ['work while ready'], 2, 1, 1],
  ['until modifier', ['wait until ready'], 2, 1, 1],
  ['rescue modifier', ['work rescue retry_job'], 2, 1, 1],
] as const;

const arms = ['def classify(kind)', '  case kind', '  when :first then 1', '  when :second then 2',
  '  when :third then 3', '  when :fourth then 4'];

cases('Ruby', parse, [{
  name: 'locates methods and lambdas under modules, classes and singleton classes',
  source: [
    'module Studio', '  module Rules', '    class Gate',
    '      def run((left, right), default = 1, *items, required:, quiet: true, **named, &block)',
    '        items.each do |item|', '          return item if item', '        end',
    '        items.map { |item| item.to_s }',
    '        badge = "🎛"; ->(item, *args) { return item unless item }', '      end',
    '      def self.build(...)', '        new(...)', '      end',
    '      class << self', '        def create = new', '      end',
    '    end', '    def reset; end', '  end', 'end',
  ].join('\r\n'),
  expect: {
    classes: 2, functions: 5,
    cyclomaticFunctions: [
      { name: 'Studio.Rules.Gate.run', line: 4, column: 7, value: 2 },
      { line: 9, column: 22, value: 2 },
      { name: 'Studio.Rules.Gate.build', line: 11, column: 7, value: 1 },
      { name: 'Studio.Rules.Gate.create', line: 15, column: 9, value: 1 },
      { name: 'Studio.Rules.reset', line: 18, column: 5, value: 1 },
    ],
    'function-parameters': [
      ['Studio.Rules.Gate.run.(anonymous)', 9, 9, 2],
      ['Studio.Rules.Gate.run', 4, 10, 7],
      ['Studio.Rules.Gate.build', 11, 13, 1],
      ['Studio.Rules.Gate.create', 15, 15, 0],
      ['Studio.Rules.reset', 18, 18, 0],
    ],
    'return-statements': [
      ['Studio.Rules.Gate.run.(anonymous)', 9, 9, 1],
      ['Studio.Rules.Gate.run', 4, 10, 1],
      ['Studio.Rules.Gate.build', 11, 13, 0],
      ['Studio.Rules.Gate.create', 15, 15, 0],
      ['Studio.Rules.reset', 18, 18, 0],
    ],
  },
},
...flowCases('work_job', body => ['def work_job', ...body, 'end'].join('\n'), flows),
...[[], ['  else 0']].map((fallback): Case => ({
  name: 'gives a four-arm case the same scores ' + (fallback.length ? 'with' : 'without') + ' a default',
  source: [...arms, ...fallback, '  end', 'end', ''].join('\n'),
  expect: { 'cyclomaticFunctions:value': [5], 'cognitiveFunctions:value': [1], cognitiveComplexity: 1 },
})), {
  name: 'locates grouped boolean expressions and the deepest nested control flow',
  source: [
    'def route(a, b, c, d)', '  if (a && b) && c || d', '    while a and (b or c)',
    '      return d', '    end', '  end', 'end', 'fallback if delayed', '',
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
  name: 'counts multiline comments and inline code, including heredoc contents',
  source: [
    '#!/usr/bin/env ruby', '# frozen_string_literal: true', '=begin', '', 'Documentation.', '=end', '',
    'def load_text', '  text = <<~RAW # Inline comment', "    it's # text", '  RAW', '  # A comment',
    '  text # More inline code', 'end', '',
  ].join('\n'),
  expect: { lines: 14, commentLines: 7, codeLines: [8, 9, 10, 11, 13, 14], functions: 1 },
}, {
  name: 'preserves line facts for malformed source without intact declarations', source: 'def broken(\n',
  expect: {
    recovery: { omitted: 0, reason: 'Unexpected syntax', location: 'line 1, column 12' }, functions: undefined, codeLines: [1],
  },
}, {
  name: 'recovery keeps a neighboring method qualified through its module and class',
  source: [
    'module Demo', '  class Worker', '    def broken', '      )', '    end',
    '    def good(flag)', '      flag ? 1 : 2', '    end', '  end', 'end', '',
  ].join('\n'),
  expect: {
    recovery: { omitted: 2, reason: 'Unexpected syntax', location: 'line 4, column 8' },
    classes: 0, functions: 1, cyclomaticFunctions: [{ name: 'Demo.Worker.good', line: 6, column: 5, value: 2 }],
  },
}, {
  name: 'finds no clones in a short method', source: 'def short; 1; end\n', expect: { 'clones:candidates': [] },
}]);

test('Ruby clone fingerprints preserve operators and abstract changed names and literals', async () => {
  const source = (name: string, variable: string, first: number, symbol = '+', comment = '') => [
    'def ' + name + '(input)', ...(comment ? [comment, ''] : []),
    '  ' + variable + ' = 0',
    ...Array.from({ length: 12 }, (_, index) => '  ' + variable + ' += input ' + symbol + ' ' + (first + index)),
    '  return ' + variable, 'end', '',
  ].join('\n');
  const { original, formatted } = await compareClones(parse, 'ruby-tokens/v1', candidates => candidates.find(item => item.line === 1), {
    original: source('first', 'total', 1), formatted: source('first', 'total', 1, '+', '  # A note'),
    renamed: source('second', 'sum', 19), operator: source('first', 'total', 1, '*'),
  }, { exact: { formatted: true, renamed: false }, similar: { formatted: true, renamed: true, operator: false } });
  assert.deepEqual([original.line, original.endLine, original.codeLines], [1, 16, 16]);
  assert.deepEqual([formatted.endLine, formatted.codeLines], [18, 16]);
  const result = await parse(source('first', 'total', 1));
  assert.ok(result.clones?.candidates.some(item => item.line === 2 && item.endLine === 15));
});
