import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { codeStructure } from '@repometry/core';
import type { CodeStructure } from '@repometry/core';
import { recoveredSyntax } from '@repometry/core/internal/model/code-structure.js';
import plugin, { dart } from '@repometry/language-dart';

const [operation] = plugin.create().operations;
assert.ok(operation);

async function parse(source: string, path = 'fixture.dart'): Promise<CodeStructure> {
  const facts = await operation!.execute({ read: <T>() => ({ path, bytes: Buffer.from(source) }) as T });
  assert.ok(codeStructure.accepts(facts));
  return facts;
}

test('registers only .dart with its pinned grammar and bundled WASM', async () => {
  assert.equal(plugin.id, 'language-dart');
  assert.deepEqual(plugin.languages?.map(language => [language.id, language.include]), [['dart', ['**/*.dart']]]);
  assert.deepEqual(plugin.tools, { 'tree-sitter-dart-orchard': '0.7.1' });
  assert.equal(hash('sha256', await readFile(dart.asset)), '421063f30fa26619b4e15b1a0515ab3d88a88a1c2de48562f2d4440812d15bb8');
  await assert.rejects(parse('int x() => 0;', 'fixture.darts'), /No grammar for fixture\.darts/);
});

test('counts local functions, method parameters, comments and class-like scopes', async () => {
  const facts = await parse([
    '/// Class docs',
    'class Value {',
    '  final int value;',
    '  Value.make(this.value) {}',
    '  int get size => value;',
    '  int show(int x, {required int y, int z = 0}) {',
    '    int local() => y + z;',
    '    return x + local();',
    '  }',
    '}',
    'mixin Extra { void help() {} }',
    'extension Label on String { int lengthen() => length + 1; }',
    '',
  ].join('\n'));
  assert.equal(facts.lines, 12);
  assert.equal(facts.commentLines, 1);
  assert.equal(facts.classes, 3);
  assert.deepEqual(facts.cyclomaticFunctions?.map(row => [row.name, row.line, row.value]), [
    ['Value.make', 4, 1], ['Value.size', 5, 1], ['Value.show', 6, 1], ['Value.show.local', 7, 1],
    ['Extra.help', 11, 1], ['Label.lengthen', 12, 1],
  ]);
  assert.equal(facts.observations?.find(row => row.check === 'function-parameters' && row.anchor === 'Value.show')?.value, 3);
});

test('counts each named logical operator and preserves the operator sequence', async () => {
  const facts = await parse([
    'int choose(bool a, bool b, bool c, int x) {',
    '  if (a && b || c) return 1;',
    '  else if (b) return 2;',
    '  return x > 0 ? x : 0;',
    '}',
  ].join('\n'));
  assert.equal(facts.cyclomaticFunctions?.[0]?.value, 6);
  assert.equal(facts.cognitiveFunctions?.[0]?.value, 5);
  assert.deepEqual(facts.observations?.filter(row => row.check === 'boolean-logic').map(row => row.value), [2]);
});

test('keeps neighbouring declarations and reports a line-only recovery', async () => {
  const partial = await parse('int first() => 1;\nint broken() { return ;??? }\nint last() => 3;\n');
  assert.deepEqual(partial.cyclomaticFunctions?.map(row => row.name), ['first', 'last']);
  const diagnostic = Reflect.get(partial, recoveredSyntax);
  assert.equal(diagnostic?.omitted, 1);
  assert.match(diagnostic.location, /^line 2, column \d+$/);

  const onlyLines = await parse('void broken(int x) { return x\n');
  assert.equal(onlyLines.lines, 1);
  assert.equal(onlyLines.functions, undefined);
  assert.equal(onlyLines.classes, undefined);
  assert.ok(Reflect.get(onlyLines, recoveredSyntax));
});
