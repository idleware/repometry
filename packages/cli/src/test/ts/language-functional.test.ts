import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { hash } from 'node:crypto';
import { test } from 'node:test';
import groovyManifest from '@repometry/language-groovy';
import fsharpManifest from '@repometry/language-fsharp';
import juliaManifest from '@repometry/language-julia';
import clojureManifest from '@repometry/language-clojure';
import { cases, expectManifest, fixtureDirectory, inspectTree, lines, parser, grammarAsset } from './helpers/language.js';

const grammars = [
  [groovyManifest, 'groovy', ['**/*.groovy', '**/*.gradle', '**/*.gvy'], '0609b58b9f3cb174bb322db25b358e5e0427f1d7a7fec555ab44580ad3702db2'],
  [fsharpManifest, 'fsharp', ['**/*.fs', '**/*.fsi', '**/*.fsx'], '9173d0e382fab231d59bf2c8ea8d3201657476ad94e9735c4901d505120b5383'],
  [juliaManifest, 'julia', ['**/*.jl'], '3f54d44ad0e7eda2e0dd38538035d6f321f6dba083a57db8bbb15e76f3aa4b71'],
  [clojureManifest, 'clojure', ['**/*.clj', '**/*.cljs', '**/*.cljc'], 'f63ecd31939b06c315c49794a628059b6f16de191a17b148a290e5f8faffbc0a'],
] as const;

for (const [manifest, id, include, sha256] of grammars) {
  const { label } = manifest.languages![0]!;
  test(label + ' advertises its extensions and ships its pinned grammar', () =>
    expectManifest(manifest, { id: 'language-' + id, tools: manifest.tools!,
      languages: [[id, include]], asset: grammarAsset(id), sha256 }));
}

cases('Groovy', parser(groovyManifest, 'sample.groovy'), [{
  name: 'measures methods and named closures',
  source: lines('class Item {', '  Item(String v) { this.name = v }',
    '  def pick(int n) { if (n > 0 && n < 3) return n; else return 0 }',
    '  def run() { switch(name) { case "a": return 1; default: return 0 } }', '}',
    'def f = { int n -> n ? 1 : 0 }', 'def g = x -> x ?: 42'),
  expect: { classes: 1, 'cyclomaticFunctions:name,line,value': [
    ['Item.Item', 2, 1], ['Item.pick', 3, 3], ['Item.run', 4, 2], ['f', 6, 2], ['g', 7, 2],
  ], 'function-parameters:value': [1, 1, 0, 1, 1], recovery: undefined },
}]);

test('Groovy analyzes Jenkinsfile only when the profile assigns it', async t => {
  const directory = await fixtureDirectory(t, {
    'pipelines/Jenkinsfile': 'def stageName() { return "build" }\n',
    'settings.gradle': 'def staticName() { return "build" }\n',
  });
  const provider = '@repometry/language-groovy';
  const configurations = [[provider], [{ use: provider, include: ['**/*.gradle', '**/Jenkinsfile'] }]];
  for (const [index, plugins] of configurations.entries()) {
    const report = await inspectTree(directory, plugins, 'groovy-jenkins-' + index);
    const parsed = report.pluginData?.inventory?.filter(({ provider }) => provider === 'language-groovy/parse');
    assert.deepEqual(parsed?.map(({ path }) => path).sort(), index === 0 ? ['settings.gradle'] : ['pipelines/Jenkinsfile', 'settings.gradle']);
  }
});

cases('F#', parser(fsharpManifest, 'Demo.fs'), [{
  name: 'measures let functions and rule guards, with no second scope for a bound lambda',
  source: lines('module Demo', 'let count n = if n > 1 && n < 5 then 2 elif n = 0 then 3 else 4',
    'let pick = function', '    | Some n when n > 0 -> n', '    | _ -> 0', 'let add = fun x y -> x + y'),
  expect: { 'cyclomaticFunctions:name,line,value': [['count', 2, 4], ['pick', 3, 4], ['add', 6, 1]],
    'function-parameters:line,endLine,value': [[2, 2, 1], [3, 5, 1], [6, 6, 2]], recovery: undefined },
}, {
  name: 'measures each member of a nested recursive group in its own range',
  source: lines('module Demo', 'let run start =', '    let rec even n =',
    '        if n = 0 then true else odd (n - 1)', '    and odd n =',
    '        n > 0 && even (n - 1)', '    and pair x y =', '        if even x || odd y then x else y',
    '    pair start start'),
  expect: {
    'cyclomaticFunctions:name,line,column,value': [
      ['run', 2, 1, 1], ['run.even', 3, 5, 2], ['run.odd', 5, 5, 2], ['run.pair', 7, 5, 3],
    ],
    'function-parameters:anchor,line,endLine,value': [
      ['run.even', 3, 4, 1], ['run.odd', 5, 6, 1], ['run.pair', 7, 8, 2], ['run', 2, 9, 1],
    ],
    recovery: undefined,
  },
}, {
  name: 'measures a callable binding after a recursive value',
  source: lines('module Demo', 'let rec fallback = 0', 'and pick n = if n > 1 then n else fallback'),
  expect: {
    'cyclomaticFunctions:name,line,value': [['pick', 3, 2]],
    'function-parameters:anchor,line,endLine,value': [['pick', 3, 3, 1]],
    recovery: undefined,
  },
}, {
  name: 'keeps comments for the next binding outside the function range',
  source: lines('module Demo', 'let f n =', '    n + 1', '', '/// Brief for g.', 'let g n = n'),
  expect: { 'function-parameters:line,endLine,value': [[2, 3, 1], [6, 6, 1]], recovery: undefined },
}, {
  name: 'counts classes without including aliases and unions',
  source: lines('module Demo', 'type Alias = int', 'type Choice = A | B', 'type Thing = class end',
    'type Item = { Value: int } with', '    member item.Increment() = item.Value + 1'),
  expect: { 'cyclomaticFunctions:name,line,value': [['Item.Increment', 6, 1]], classes: 1, recovery: undefined },
}, {
  name: 'parses signatures without counting interface declarations that lack bodies',
  path: 'Demo.fsi',
  source: lines('module Demo', '', 'val count : int -> int', '', 'val add : int -> int -> int'),
  expect: { functions: 0, recovery: undefined },
}]);

test('F# ships a separately pinned signature grammar', async () => {
  assert.equal(fsharpManifest.version, '1.0.1');
  const asset = grammarAsset('fsharp', 'tree-sitter-signature.wasm');
  assert.equal(hash('sha256', await readFile(asset)), '977f5f2728ec2c933b114f66fd5abc3f681ce866b71ed64445d982d76e8d28b6');
});

cases('Julia', parser(juliaManifest, 'sample.jl'), [{
  name: 'counts distinct methods and blocks, including assignment syntax and multiple dispatch',
  source: lines('module Demo', 'function go(x)', '  if x > 0 && x < 3', '    return x',
    '  elseif x < 0', '    return -x', '  end', '  0', 'end',
    'go(x::T) where T = x ? 1 : 0', 'g = (x,y) -> x+y', 'map(xs) do x', '  x + 1', 'end', 'end'),
  expect: { 'cyclomaticFunctions:name,line,value': [
    ['go', 2, 4], ['go', 10, 2], ['g', 11, 1], [undefined, 12, 1],
  ], 'function-parameters:line,endLine,value': [[2, 9, 1], [10, 10, 1], [11, 11, 2], [12, 14, 1]], recovery: undefined },
}]);

cases('Clojure', parser(clojureManifest, 'sample.cljc'), [{
  name: 'counts arities separately and ignores discarded or quoted forms',
  source: lines('(ns sample)', '(defn choose', '  ([x] (if x 1 0))', '  ([x y] (cond (and x y) x :else y)))',
    '(defn use-let [x] (let [y x] (if y 1 0)))', '(map #(if %1 %2 %3) xs)',
    '#_(defn ignore-me [x] x)', "'(defn quoted [x] x)"),
  expect: { 'cyclomaticFunctions:name,line,value': [
    ['choose', 3, 2], ['choose', 4, 3], ['use-let', 5, 2], [undefined, 6, 2],
  ], 'function-parameters:line,endLine,value': [[3, 3, 1], [4, 4, 2], [5, 5, 1], [6, 6, 3]], recovery: undefined },
}]);
cases('Clojure records', parser(clojureManifest, 'records.cljc'), [{
  name: 'names record and type methods after their class and leaves a reify method unqualified',
  source: lines('(defrecord Point [x y]', '  Shape', '  (area [this] (if (> x 0) x y))', '  (scale [this k & more] (when k (* k x))))',
    '(deftype Box [w]', '  Sized', '  (size [_] w))', '(def made (reify Shape (area [_] (if true 1 2))))'),
  expect: { classes: 2, 'cyclomaticFunctions:name,line,value': [['Point.area', 3, 2], ['Point.scale', 4, 2], ['Box.size', 7, 1], ['area', 8, 2]], 'function-parameters:line,endLine,value': [[3, 3, 1], [4, 4, 3], [7, 7, 1], [8, 8, 1]], recovery: undefined },
}]);
