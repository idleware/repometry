import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { codeStructure } from '@repometry/core';
import type { CodeStructure, StructuralCheck } from '@repometry/core';
import plugin, { ocaml, ocamlInterface, ocamlLanguage } from '@repometry/language-ocaml';

const [operation] = plugin.create().operations;
assert.ok(operation);

async function parse(path: string, source: string | Uint8Array): Promise<CodeStructure> {
  const bytes = typeof source === 'string' ? Buffer.from(source) : source;
  const facts = await operation!.execute({
    read: <T>(port: string) => {
      assert.equal(port, 'file');
      return { path, bytes } as T;
    },
  });
  assert.ok(codeStructure.accepts(facts));
  return facts;
}

function observations(facts: CodeStructure, check: StructuralCheck) {
  return (facts.observations ?? []).filter(row => row.check === check)
    .map(({ anchor, line, endLine, value }) => [anchor, line, endLine, value]);
}

const fixtures = {
  implementation: { path: 'sample.ml', source: [
    '(* OCaml counts nested (* authored *) comments.',
    '   Lines in this comment remain outside code. *)',
    'module type Readable = sig',
    '  val read : int -> int',
    'end',
    'module Render = struct',
    '  let constant = 1',
    '  let choose a b c =',
    '    if a && b || c then 1',
    '    else if c then 2 else 0',
    '  let optional ?(add = 1) ~value () = value + add',
    'end',
    'module Alias = Render',
    'let classify = function',
    '  | Some value when value > 2 -> value',
    '  | _ -> 0',
    'let literal = (fun value -> value + 1)',
    'let mapped = List.map (fun thing -> thing + 1)',
    'class counter start = object',
    '  method bump step = start + step',
    'end',
    '',
  ].join('\n') },
  interface: { path: 'sample.mli', source: [
    '(** A public interface. *)',
    'val publish : int -> int',
    'module type Readable = sig',
    '  val read : int -> int',
    'end',
    'module Render : sig',
    '  val choose : bool -> bool -> bool -> int',
    'end',
    'class counter : int -> object',
    '  method bump : int -> int',
    'end',
    '',
  ].join('\n') },
  flow: { path: 'flow.ml', source: [
    'let scan items =',
    '  for index = 0 to List.length items do',
    '    while index > 0 do ignore index done',
    '  done;',
    '  try',
    '    match items with',
    '    | item :: _ -> item',
    '    | _ -> 0',
    '  with',
    '  | Failure _ -> -1',
    '',
    'let chained yes next =',
    '  if yes then 1 else if next then 2 else 3',
    '',
    'let nested yes next =',
    '  if yes then 1 else (if next then 2 else 3)',
    '',
  ].join('\n') },
  clones: { path: 'clone.ml', source: [
    'let calculate add =',
    '  let a = 1 in',
    '  let b = 2 in',
    '  let c = 3 in',
    '  let d = 4 in',
    '  let e = 5 in',
    '  let f = 6 in',
    '  let g = 7 in',
    '  let h = 8 in',
    '  let i = 9 in',
    '  let pair = (10, 11) in',
    '  let name = "sample" in',
    '  let text = {|sample literal|} in',
    "  let marker = 'a' in",
    '  add (a + b + c + d + e + f + g + h + i + fst pair + String.length name + String.length text + Char.code marker)',
    '',
  ].join('\n') },
};

test('registers both OCaml dialects under one provider with exact official WASMs', async () => {
  assert.equal(plugin.id, 'language-ocaml');
  assert.deepEqual(plugin.tools, { 'tree-sitter-ocaml': '0.25.0' });
  assert.equal(plugin.languages?.length, 1);
  assert.deepEqual(plugin.languages?.[0]?.include, ['**/*.ml', '**/*.mli']);
  assert.deepEqual(ocamlLanguage.extensions, ['.ml', '.mli']);
  assert.deepEqual(ocaml.language.extensions, ['.ml']);
  assert.deepEqual(ocamlInterface.language.extensions, ['.mli']);
  assert.deepEqual(plugin.create().operations.map(({ id }) => id), ['parse']);
  assert.equal(hash('sha256', await readFile(ocaml.asset)), '589e0b53a78fa7b80251cf7c1193b32ccc593849d2987666c0a303f1cbd789fc');
  assert.equal(hash('sha256', await readFile(ocamlInterface.asset)), '583838736a0f4376e437848be410b99186b9033fc19695dce954e1abd6e8e043');
});

test('measures implementation scopes, callable bindings, optional parameters and exact positions', async () => {
  const facts = await parse(fixtures.implementation.path, fixtures.implementation.source);
  assert.equal(facts.lines, 21);
  assert.equal(facts.commentLines, 2);
  assert.deepEqual(facts.codeLines, Array.from({ length: 19 }, (_, index) => index + 3));
  assert.equal(facts.classes, 3);
  assert.equal(facts.functions, 6);
  assert.deepEqual(facts.cyclomaticFunctions?.map(({ name, line, column, value }) => [name, line, column, value]), [
    ['Render.choose', 8, 7, 5], ['Render.optional', 11, 7, 1], ['classify', 14, 5, 3],
    ['literal', 17, 5, 1], [undefined, 18, 24, 1], ['counter.bump', 20, 3, 1],
  ]);
  assert.deepEqual(facts.cognitiveFunctions?.map(({ value }) => value), [5, 0, 3, 0, 0, 0]);
  assert.equal(facts.cognitiveComplexity, 8);
  assert.deepEqual(observations(facts, 'function-parameters'), [
    ['Render.choose', 8, 10, 3], ['Render.optional', 11, 11, 3], ['classify', 14, 16, 1],
    ['literal', 17, 17, 1], ['(anonymous)', 18, 18, 1], ['counter.bump', 20, 20, 1],
  ]);
  assert.deepEqual(observations(facts, 'return-statements').map(row => row[3]), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(observations(facts, 'boolean-logic'), [['Render.choose', 9, 9, 2]]);
  assert.deepEqual(observations(facts, 'nested-control-flow'), [['Render.choose', 9, 10, 1], ['classify', 15, 15, 2]]);
});

test('routes signatures to the interface grammar and leaves function counts at zero', async () => {
  const { path, source } = fixtures.interface;
  const facts = await parse(path, source);
  assert.equal(facts.classes, 3);
  assert.equal(facts.functions, 0);
  assert.deepEqual(facts.cyclomaticFunctions, []);
  assert.equal(facts.lines, 11);
  assert.equal(facts.commentLines, 1);
  assert.deepEqual(facts.codeLines, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  await assert.rejects(parse('implementation-renamed.mli', 'let compute value = value + 1\n'), SyntaxError);
});

test('counts guarded branches, loops, matching and exception handlers with the expected nesting', async () => {
  const facts = await parse(fixtures.flow.path, fixtures.flow.source);
  // Two loops, one refutable match arm and one exception arm add four cyclomatic points to scan.
  // The first conditional chain keeps depth one, while parentheses make the second conditional nested.
  assert.deepEqual(facts.cyclomaticFunctions?.map(({ name, value }) => [name, value]), [
    ['scan', 5], ['chained', 3], ['nested', 3],
  ]);
  assert.deepEqual(facts.cognitiveFunctions?.map(({ value }) => value), [6, 3, 5]);
  assert.deepEqual(observations(facts, 'nested-control-flow'), [
    ['scan', 3, 3, 2], ['chained', 13, 13, 1], ['nested', 16, 16, 2],
  ]);
});

test('fingerprints complete authored bindings and abstracts numeric, quoted and character literals in similar clones', async () => {
  const { path, source } = fixtures.clones;
  const [original, repeated, edited] = await Promise.all([
    parse(path, source), parse('repeated.ml', source),
    parse('edited.ml', source.replace('a = 1', 'a = 10').replace('"sample"', '"other"')
      .replace('{|sample literal|}', '{|other literal|}').replace("'a'", "'b'")),
  ]);
  const full = (facts: CodeStructure) => facts.clones?.candidates.find(candidate =>
    candidate.line === 1 && candidate.endLine === 15 && candidate.start === 4);
  const a = full(original);
  const b = full(repeated);
  const c = full(edited);
  assert.ok(a && b && c);
  assert.equal(original.clones?.scheme, 'ocaml-tokens/v1');
  assert.equal(a.codeLines, 15);
  assert.equal(a.nodes, 110);
  assert.equal(b.exact, a.exact);
  assert.notEqual(c.exact, a.exact);
  assert.equal(c.similar, a.similar);
});

test('rejects damaged implementations, unexpanded interface templates and invalid UTF-8', async () => {
  await assert.rejects(parse('broken.ml', 'let valid x = x\nlet broken =\n'), SyntaxError);
  await assert.rejects(parse('float.template.mli', 'val f : int -> int\nFLOATARRAY\n'), SyntaxError);
  await assert.rejects(parse('bad.mli', Uint8Array.of(0xff)), TypeError);
});
