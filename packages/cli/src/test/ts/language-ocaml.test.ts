import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import plugin, { ocaml, ocamlInterface, ocamlLanguage } from '@repometry/language-ocaml';
import { cases, compareClones, expectManifest, lines, parser } from './helpers/language.js';

const parse = parser(plugin, 'sample.ml');

test('OCaml registers both dialects under one provider with exact official WASMs', async () => {
  await expectManifest(plugin, { id: 'language-ocaml', tools: { 'tree-sitter-ocaml': '0.25.0' }, languages: [['ocaml', ['**/*.ml', '**/*.mli']]],
    asset: ocaml.asset, sha256: '589e0b53a78fa7b80251cf7c1193b32ccc593849d2987666c0a303f1cbd789fc' });
  assert.deepEqual(ocamlLanguage.extensions, ['.ml', '.mli']);
  assert.deepEqual(ocaml.language.extensions, ['.ml']);
  assert.deepEqual(ocamlInterface.language.extensions, ['.mli']);
  assert.deepEqual(plugin.create().operations.map(({ id }) => id), ['parse']);
  assert.equal(hash('sha256', await readFile(ocamlInterface.asset)), '583838736a0f4376e437848be410b99186b9033fc19695dce954e1abd6e8e043');
});

cases('OCaml', parse, [{
  name: 'measures implementation scopes, callable bindings, optional parameters and exact positions',
  source: lines(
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
  ),
  expect: {
    lines: 21, commentLines: 2, codeLines: Array.from({ length: 19 }, (_, index) => index + 3), classes: 3, functions: 6,
    'cyclomaticFunctions:name,line,column,value': [
      ['Render.choose', 8, 7, 5], ['Render.optional', 11, 7, 1], ['classify', 14, 5, 3],
      ['literal', 17, 5, 1], [undefined, 18, 24, 1], ['counter.bump', 20, 3, 1],
    ],
    'cognitiveFunctions:value': [5, 0, 3, 0, 0, 0],
    cognitiveComplexity: 8,
    'function-parameters': [
      ['Render.choose', 8, 10, 3], ['Render.optional', 11, 11, 3], ['classify', 14, 16, 1],
      ['literal', 17, 17, 1], ['(anonymous)', 18, 18, 1], ['counter.bump', 20, 20, 1],
    ],
    'return-statements:value': [0, 0, 0, 0, 0, 0],
    'boolean-logic': [['Render.choose', 9, 9, 2]],
    'nested-control-flow': [['Render.choose', 9, 10, 1], ['classify', 15, 15, 2]],
  },
}, {
  name: 'routes signatures to the interface grammar and leaves function counts at zero', path: 'sample.mli',
  source: lines(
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
  ),
  expect: { classes: 3, functions: 0, cyclomaticFunctions: [], lines: 11, commentLines: 1, codeLines: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
}, {
  name: 'rejects an implementation in an interface file', source: 'let compute value = value + 1\n',
  path: 'implementation-renamed.mli', rejects: SyntaxError,
}, {
  name: 'counts guarded branches, loops, matching and exception handlers with the expected nesting', path: 'flow.ml',
  source: lines(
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
  ),
  expect: {
    // Two loops, one refutable match arm and one exception arm add four cyclomatic points to scan.
    // The first conditional chain keeps depth one, while parentheses make the second conditional nested.
    'cyclomaticFunctions:name,value': [['scan', 5], ['chained', 3], ['nested', 3]],
    'cognitiveFunctions:value': [6, 3, 5],
    'nested-control-flow': [['scan', 3, 3, 2], ['chained', 13, 13, 1], ['nested', 16, 16, 2]],
  },
},
{ name: 'rejects damaged implementations', source: 'let valid x = x\nlet broken =\n', path: 'broken.ml', rejects: SyntaxError },
{ name: 'rejects unexpanded interface templates', source: 'val f : int -> int\nFLOATARRAY\n', path: 'float.template.mli',
  rejects: SyntaxError },
{ name: 'rejects invalid UTF-8', source: Uint8Array.of(0xff), path: 'bad.mli', rejects: TypeError },
]);

test('OCaml fingerprints complete authored bindings and abstracts numeric, quoted and character literals in similar clones', async () => {
  const source = lines(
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
  );
  const { original } = await compareClones(parse, 'ocaml-tokens/v1',
    candidates => candidates.find(candidate => candidate.line === 1 && candidate.endLine === 15 && candidate.start === 4), {
      original: [source, 'clone.ml'], repeated: [source, 'repeated.ml'],
      edited: [source.replace('a = 1', 'a = 10').replace('"sample"', '"other"')
        .replace('{|sample literal|}', '{|other literal|}').replace("'a'", "'b'"), 'edited.ml'],
    }, { exact: { repeated: true, edited: false }, similar: { edited: true } });
  assert.equal(original.codeLines, 15);
  assert.equal(original.nodes, 110);
});
