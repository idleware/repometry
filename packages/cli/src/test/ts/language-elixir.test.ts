import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import type { CodeStructure } from '@repometry/core';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import manifest from '@repometry/language-elixir';
import { cases, expectManifest, fixtureDirectory, inspectTree, parser, grammarAsset } from './helpers/language.js';

const parse = parser(manifest, 'fixture.ex');
const rows = 'name,line,column,value';

test('the Elixir package keeps its official WASM, license and notice', async () => {
  await expectManifest(manifest, { id: 'language-elixir', tools: { 'tree-sitter-elixir': '0.3.5' }, languages: [['elixir', ['**/*.ex', '**/*.exs']]],
    asset: grammarAsset('elixir'), sha256: '1818ae0d7343f880abb0b7932c9a815f09896ca67b3e126096a2dd7677d1477b' });
  assert.deepEqual(manifest.languages?.[0]?.include.map(pattern => pattern.slice(4)), ['.ex', '.exs']);
  assert.match(await readFile(new URL('tree-sitter.LICENSE', grammarAsset('elixir')), 'utf8'), /Apache License\s+Version 2\.0/);
  assert.match(await readFile(new URL('tree-sitter.NOTICE', grammarAsset('elixir')), 'utf8'), /The MIT License/);
});

cases('Elixir', parse, [{
  name: 'scopes modules and body-bearing declarations and separates anonymous functions', path: 'scope.exs',
  source: String.raw`# Top comment.
defmodule Outer do
  defmodule Worker do
    def run(x \\ 0)
    def run(x) when x > 0 and x < 10 do
      # Body comment.
      chooser = fn y, z when is_integer(y) -> {y, z}; y, z -> {y, z} end
      chooser.(x, x) # Inline comment.
    end
    defp private, do: :ok
    defmacro public(value), do: quote(do: unquote(value))
    defmacrop hidden(value), do: value
  end
end
defprotocol Sized do
  def size(value)
end
defimpl Sized, for: Outer.Worker do
  def size(_), do: 1
end
`,
  expect: {
    lines: 20, commentLines: 2, codeLines: [2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
    classes: 4, functions: 6, cognitiveComplexity: 1,
    [`cyclomaticFunctions:${rows}`]: [
      ['Outer.Worker.run', 5, 5, 3], [undefined, 7, 17, 2], ['Outer.Worker.private', 10, 5, 1],
      ['Outer.Worker.public', 11, 5, 1], ['Outer.Worker.hidden', 12, 5, 1], ['Sized.Outer.Worker.size', 19, 3, 1],
    ],
    'function-parameters': [
      ['Outer.Worker.run.(anonymous)', 7, 7, 2], ['Outer.Worker.run', 5, 9, 1], ['Outer.Worker.private', 10, 10, 0],
      ['Outer.Worker.public', 11, 11, 1], ['Outer.Worker.hidden', 12, 12, 1], ['Sized.Outer.Worker.size', 19, 19, 1],
    ],
    'return-statements:value': [0, 0, 0, 0, 0, 0],
  },
}, {
  name: 'if and unless count ordinary and alternate branches at equivalent depths',
  source: `defmodule Demo do
  def choose(a, b, c) do
    if a && (b || c) && a do
      unless b, do: 1, else: 2
    else
      if c do
        3
      else
        4
      end
    end
  end
end
`,
  expect: {
    [`cyclomaticFunctions:${rows}`]: [['Demo.choose', 2, 3, 7]], [`cognitiveFunctions:${rows}`]: [['Demo.choose', 2, 3, 11]],
    'nested-control-flow': [['Demo.choose', 4, 4, 2]], 'boolean-logic': [['Demo.choose', 3, 3, 3]],
  },
}, {
  name: 'counts inline captures and uses code-point columns with CRLF source',
  source: 'value = "🧪"; fn -> value end\r\ncapture = &(&1 + &2)\r\nreference = &String.length/1\r\n',
  expect: {
    lines: 3, [`cyclomaticFunctions:${rows}`]: [[undefined, 1, 14, 1], [undefined, 2, 11, 1]],
    'function-parameters': [['(anonymous)', 1, 1, 0], ['(anonymous)', 2, 2, 2]],
  },
}, {
  name: 'counts comprehension generators, match arms, guards, and exception handlers',
  source: `defmodule Worker do
  def run(input) do
    for x <- input, x > 0, y <- [x], do: y
    with {:ok, a} <- fetch(input), {:ok, b} <- fetch(a), do: b
    case input do
      {:ok, x} when x > 0 -> x
      _ -> 0
    end
    cond do
      input != [] -> :yes
      true -> :no
    end
    receive do
      {:data, value} -> value
      ignored -> ignored
    after 10 -> :timeout
    end
    try do
      do_work()
    rescue
      ArgumentError -> :error
    catch
      :throw, value -> value
    else
      {:ok, value} -> value
    after
      cleanup()
    end
  end
end
`,
  expect: {
    [`cyclomaticFunctions:${rows}`]: [['Worker.run', 2, 3, 14]], [`cognitiveFunctions:${rows}`]: [['Worker.run', 2, 3, 7]],
    'nested-control-flow': [['Worker.run', 3, 3, 1]],
  },
}, {
  name: 'counts case arms in keyword and do-block forms',
  source: `defmodule Worker do
  def inline(value), do: case(value, do: ({:ok, x} -> x; _ -> 0))
  def block(value) do
    case value do
      {:ok, x} -> x
      _ -> 0
    end
  end
end
`,
  expect: {
    [`cyclomaticFunctions:${rows}`]: [['Worker.inline', 2, 3, 2], ['Worker.block', 3, 3, 2]],
    [`cognitiveFunctions:${rows}`]: [['Worker.inline', 2, 3, 1], ['Worker.block', 3, 3, 1]],
  },
}, {
  name: 'rejects a malformed file even when it has a valid earlier function',
  source: 'defmodule Good do\n  def valid, do: :ok\nend\n\ndefmodule Broken do\n  def broken(\n',
  rejects: { name: 'SyntaxError', message: 'Unexpected syntax at line 6, column 14' },
}]);

test('Elixir clone fingerprints preserve declared code spans and normalize names and literals', async () => {
  const source = (name: string, offset: number, comment = '') => ['defmodule Repeated do', `  def ${name}(input) do`,
    '    first = input + 10', comment,
    ...Array.from({ length: 14 }, (_, index) => `    a${index} = input + ${offset + index}`),
    '    first + a13', '  end', 'end', ''].join('\n');
  const plain = await parse(source('left', 20));
  const commented = await parse(source('left', 20, '    # Formatting only.'));
  const renamed = await parse(source('right', 40));
  const candidates = (result: CodeStructure) => result.clones?.candidates.filter(row => row.line === 2 || row.line === 3) ?? [];
  assert.equal(plain.clones?.scheme, 'elixir-tokens/v1');
  assert.deepEqual(candidates(plain).map(({ line, endLine, codeLines, nodes }) => [line, endLine, codeLines, nodes]),
    [[2, 20, 18, 85], [2, 20, 18, 80]]);
  assert.deepEqual(candidates(plain).map(row => row.exact), candidates(commented).map(row => row.exact));
  assert.deepEqual(candidates(plain).map(row => row.similar), candidates(renamed).map(row => row.similar));
  assert.notDeepEqual(candidates(plain).map(row => row.exact), candidates(renamed).map(row => row.exact));
});

test('Elixir reports copied bodies and exact function positions across .ex and .exs', async t => {
  const body = [
    '    width = input.width',
    '    height = input.height',
    '    padding = input.padding',
    '    padded_width = width + padding',
    '    padded_height = height + padding',
    '    area = padded_width * padded_height',
    '    perimeter = 2 * (padded_width + padded_height)',
    '    origin = {input.x, input.y}',
    '    size = {padded_width, padded_height}',
    '    dimensions = %{area: area, perimeter: perimeter}',
    '    details = %{origin: origin, size: size}',
    '    if area > 100, do: {:large, dimensions, details}, else: {:small, dimensions, details}',
  ].join('\n');
  const directory = await fixtureDirectory(t, {
    'box.ex': `defmodule Box do\n  def measure(input) do\n${body}\n  end\nend\n`,
    'panel.exs': `# Adjusted signature.\ndefmodule Panel do\n  @doc "🧪"; def classify(input, _options) do\n${body}\n  end\nend\n`,
  });
  const report = await inspectTree(directory, [manifest]);
  assert.equal(report.status, 'complete');
  assert.deepEqual(report.scope, { files: 2, parsed: 2 });
  assert.deepEqual(report.measurements.filter(row => row.definition === definitions.complexity), [
    { definition: definitions.complexity, target: 'function', path: 'box.ex', line: 2, column: 3, name: 'Box.measure', value: 2 },
    { definition: definitions.complexity, target: 'function', path: 'panel.exs', line: 3, column: 13, name: 'Panel.classify', value: 2 },
  ]);
  const copies = report.findings?.filter(row => row.category === 'duplication') ?? [];
  assert.deepEqual(copies.map(({ rule, path, line, endLine, related }) => ({ rule, path, line, endLine, related })), [
    { rule: 'identical-code', path: 'box.ex', line: 2, endLine: 15, related: [{ path: 'panel.exs', line: 3, endLine: 16 }] },
  ]);
  assert.deepEqual(report.measurements.filter(row => row.definition === definitions.duplicatedLines).map(({ path, value }) => [path, value]),
    [['box.ex', 14], ['panel.exs', 14]]);
});
