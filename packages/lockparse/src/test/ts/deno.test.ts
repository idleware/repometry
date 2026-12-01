import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { detect, parse } from '../../main/ts/index.js';
import type { LockGraph, LockInput } from '../../main/ts/index.js';

const resource = (name: string): string => readFileSync(new URL('../../../../src/test/resources/deno/' + name, import.meta.url), 'utf8');

function read(text: string, extra: Partial<LockInput> = {}): LockGraph {
  const graph = parse({ path: 'deno.lock', text, ...extra });
  if ('error' in graph) assert.fail(graph.error.message);
  return graph;
}

const rows = (graph: LockGraph) => graph.packages.map(({ id, version, source, direct, line, endLine }) => [id, version, source, direct, line, endLine]);
const byId = (graph: LockGraph, id: string) => graph.packages.find(pkg => pkg.id === id);
const targets = (graph: LockGraph, from: string) => graph.edges.filter(edge => edge.from === from).map(edge => edge.to);

const reactDom = 'pkg:npm/react-dom@19.1.1';
const simpleEdges = [
  { from: reactDom, to: 'pkg:npm/react@19.2.8' },
  { from: reactDom, to: 'pkg:npm/scheduler@0.26.0' },
];

test('deno reads the npm section of a version 2 lockfile', () => {
  assert.equal(detect('app/deno.lock', ''), 'deno');
  const graph = read(resource('simple-v2.lock'));
  assert.equal(graph.format, 'deno');
  assert.equal(graph.ecosystem, 'deno');
  assert.deepEqual(rows(graph), [
    [reactDom, '19.1.1', 'registry', true, 9, 15],
    ['pkg:npm/react@19.2.8', '19.2.8', 'registry', false, 16, 19],
    ['pkg:npm/scheduler@0.26.0', '0.26.0', 'registry', false, 20, 23],
  ]);
  assert.equal(byId(graph, 'pkg:npm/react@19.2.8')?.integrity,
    'sha512-PWaYA1L/q9u2u7xYQi+Y3L3Yfnie7XyLeaJICV1MGD6LprsBxcAqGjYyr0eY3p+QdsA+x/Irkt4Qif8D63+Sbw==');
  assert.deepEqual(graph.edges, simpleEdges);
  assert.deepEqual(graph.roots, []);
  assert.deepEqual(graph.losses, ['roots', 'groups', 'licenses']);
});

test('deno reads npm and JSR packages from the version 3, 4 and 5 layouts', () => {
  const lines = {
    'simple-v3.lock': [[10, 15], [16, 18], [21, 27], [28, 31], [32, 35]],
    'simple-v4.lock': [[9, 14], [15, 17], [20, 26], [27, 29], [30, 32]],
    'simple-v5.lock': [[9, 14], [15, 17], [20, 26], [27, 29], [30, 32]],
  };
  for (const [name, spans] of Object.entries(lines)) {
    const graph = read(resource(name));
    assert.deepEqual(rows(graph), [
      ['pkg:jsr/%40std/assert@1.0.19', '1.0.19', 'registry', true, ...spans[0]!],
      ['pkg:jsr/%40std/internal@1.0.14', '1.0.14', 'registry', false, ...spans[1]!],
      [reactDom, '19.1.1', 'registry', true, ...spans[2]!],
      ['pkg:npm/react@19.2.8', '19.2.8', 'registry', false, ...spans[3]!],
      ['pkg:npm/scheduler@0.26.0', '0.26.0', 'registry', false, ...spans[4]!],
    ], name);
    assert.equal(byId(graph, 'pkg:jsr/%40std/internal@1.0.14')?.integrity,
      'sha256:291516b3d4c35024d6ffbc0a9df5bf4c64116e05b50012cf846710152d2ffdf7');
    assert.deepEqual(graph.edges, [...simpleEdges, { from: 'pkg:jsr/%40std/assert@1.0.19', to: 'pkg:jsr/%40std/internal@1.0.14' }], name);
    assert.ok(graph.packages.every(pkg => pkg.groups.length === 0));
    assert.deepEqual(graph.losses, ['roots', 'groups', 'licenses'], name);
  }
});

test('deno reads real lockfiles of every version', () => {
  const hono = read(resource('hono-v2.lock'));
  assert.equal(hono.packages.length, 38);
  assert.equal(hono.edges.length, 43);
  assert.deepEqual(hono.packages.filter(pkg => pkg.direct === true).map(pkg => pkg.id), ['pkg:npm/%40medley/router@0.2.1',
    'pkg:npm/find-my-way@7.6.0', 'pkg:npm/koa-router@12.0.0', 'pkg:npm/koa-tree-router@0.12.1', 'pkg:npm/mitata@0.1.6', 'pkg:npm/trek-router@1.2.0']);
  assert.deepEqual(targets(hono, 'pkg:npm/%40medley/router@0.2.1'), ['pkg:npm/object-treeify@1.1.33']);
  assert.deepEqual(hono.losses, ['roots', 'groups', 'licenses']);

  const svova = read(resource('svova-v3.lock'));
  assert.equal(svova.packages.length, 199);
  assert.equal(svova.packages.filter(pkg => pkg.id.startsWith('pkg:jsr/')).length, 12);
  assert.equal(svova.edges.length, 237);
  // The only peer variant of a package keeps the plain package URL.
  assert.equal(byId(svova, 'pkg:npm/%40sveltejs/kit@2.5.24')?.direct, true);
  assert.equal(byId(svova, 'pkg:jsr/%40cliffy/prompt@1.0.0-rc.5')?.direct, false);
  assert.deepEqual(svova.losses, ['roots', 'groups', 'licenses']);

  // No workspace record: what code imports is told from JSR requirements only by the specifiers they use.
  const toolbox = read(resource('catppuccin-toolbox-v4.lock'));
  assert.deepEqual(toolbox.packages.map(pkg => [pkg.id, pkg.direct]), [
    ['pkg:jsr/%40std/assert@0.226.0', true], ['pkg:jsr/%40std/assert@1.0.7', true], ['pkg:jsr/%40std/assert@1.0.11', true],
    ['pkg:jsr/%40std/internal@1.0.5', false], ['pkg:jsr/%40std/yaml@1.0.5', true], ['pkg:npm/ajv@8.17.1', true],
    ['pkg:npm/fast-deep-equal@3.1.3', false], ['pkg:npm/fast-uri@3.0.6', false], ['pkg:npm/json-schema-traverse@1.0.0', false],
    ['pkg:npm/require-from-string@2.0.2', false]]);
  assert.deepEqual(toolbox.losses, ['roots', 'direct', 'groups', 'licenses']);

  const brewform = read(resource('brewform-v5.lock'));
  assert.equal(brewform.packages.length, 590);
  assert.equal(brewform.packages.filter(pkg => pkg.id.startsWith('pkg:jsr/')).length, 7);
  assert.equal(brewform.edges.length, 922);
  assert.equal(brewform.packages.filter(pkg => pkg.direct === true).length, 39);
  // Workspace members request packages too.
  assert.deepEqual([byId(brewform, 'pkg:npm/%40resvg/resvg-js@2.6.2')?.direct, byId(brewform, 'pkg:npm/react@19.2.7')?.direct], [true, true]);
  // An aliased dependency points at the package it installs.
  assert.deepEqual(targets(brewform, 'pkg:npm/%40deno/vite-plugin@2.0.2'),
    ['pkg:npm/%40jsr/deno__loader@0.5.0', 'pkg:npm/%40jsr/std__jsonc@1.0.2', 'pkg:npm/vite@8.1.0']);
  assert.deepEqual(rows(brewform).find(([id]) => id === 'pkg:npm/%40jsr/deno__loader@0.5.0'),
    ['pkg:npm/%40jsr/deno__loader@0.5.0', '0.5.0', 'registry', false, 745, 748]);
  assert.deepEqual(brewform.losses, ['roots', 'groups', 'licenses']);
});

test('deno keeps peer variants apart and reads mirror, patched and stray entries', () => {
  const graph = read(JSON.stringify({
    version: '5',
    specifiers: { 'npm:a@1': '1.0.0_peer@1.0.0', 'npm:a@^1': '1.0.0_peer@2.0.0', 'npm:mirror@1': '1.0.0', 'npm:patched@1': '1.0.0' },
    npm: {
      'a@1.0.0_peer@1.0.0': { integrity: 'sha512-AAAA', dependencies: ['peer@1.0.0'] },
      'a@1.0.0_peer@2.0.0': { integrity: 'sha512-AAAA', dependencies: ['peer@2.0.0', 'missing'], optionalDependencies: ['platform'] },
      'peer@1.0.0': { integrity: 'sha512-BBBB' },
      'peer@2.0.0': { integrity: 'sha512-CCCC' },
      'mirror@1.0.0': { integrity: 'aa'.repeat(20), tarball: 'https://registry.npmjs.org/mirror/-/mirror-1.0.0.tgz' },
      'patched@1.0.0': {},
      'stray@1.0.0': { integrity: 'sha512-DDDD', dependencies: ['alias@npm:peer@1.0.0'] },
    },
    workspace: { dependencies: ['npm:a@1', 'npm:a@^1', 'npm:mirror@1', 'npm:patched@1', 'npm:never-installed@1'] },
  }, null, 2), { detectPublicRegistry: true });
  assert.deepEqual(graph.packages.map(({ id, source, direct, integrity, publicRegistry }) => [id, source, direct, integrity, publicRegistry]), [
    ['pkg:npm/a@1.0.0?peers=peer%401.0.0', 'registry', true, 'sha512-AAAA', undefined],
    ['pkg:npm/a@1.0.0?peers=peer%402.0.0', 'registry', true, 'sha512-AAAA', undefined],
    ['pkg:npm/peer@1.0.0', 'registry', false, 'sha512-BBBB', undefined],
    ['pkg:npm/peer@2.0.0', 'registry', false, 'sha512-CCCC', undefined],
    ['pkg:npm/mirror@1.0.0', 'registry', true, 'sha1-qqqqqqqqqqqqqqqqqqqqqqqqqqo=', true],
    ['pkg:npm/patched@1.0.0', 'unknown', true, undefined, undefined],
    ['pkg:npm/stray@1.0.0', 'registry', false, 'sha512-DDDD', undefined],
  ]);
  assert.deepEqual(graph.edges, [
    { from: 'pkg:npm/a@1.0.0?peers=peer%401.0.0', to: 'pkg:npm/peer@1.0.0' },
    { from: 'pkg:npm/a@1.0.0?peers=peer%402.0.0', to: 'pkg:npm/peer@2.0.0' },
    { from: 'pkg:npm/stray@1.0.0', to: 'pkg:npm/peer@1.0.0' },
  ]);
  assert.deepEqual(graph.losses, ['edges', 'roots', 'groups', 'licenses']);
});

test('deno reads the section layout Deno reads for the declared version', () => {
  const nested = { packages: { specifiers: { 'npm:old@1': 'npm:old@1.0.0' }, npm: { 'old@1.0.0': { integrity: 'sha512-AAAA', dependencies: {} } } } };
  const top = { specifiers: { 'npm:new@1': '1.0.0' }, npm: { 'new@1.0.0': { integrity: 'sha512-BBBB' } } };
  // A version 3 file written with the later top-level layout is read in full.
  assert.deepEqual(read(JSON.stringify({ version: '3', ...top })).packages.map(pkg => [pkg.id, pkg.direct]), [['pkg:npm/new@1.0.0', true]]);
  // A version 3 file with both layouts reads its own; a version 4 file ignores the earlier one.
  assert.deepEqual(read(JSON.stringify({ version: '3', ...nested, ...top })).packages.map(pkg => pkg.id), ['pkg:npm/old@1.0.0']);
  assert.deepEqual(read(JSON.stringify({ version: '4', ...nested, ...top })).packages.map(pkg => pkg.id), ['pkg:npm/new@1.0.0']);
  // Without a workspace or specifiers nothing says what the project requests.
  const bare = read(JSON.stringify({ version: '5', npm: { 'x@1.0.0': { integrity: 'sha512-AAAA' } } }));
  assert.deepEqual(bare.packages.map(pkg => pkg.direct), ['unknown']);
  assert.deepEqual(bare.losses, ['roots', 'direct', 'groups', 'licenses']);
  // Remote modules are not packages.
  const remote = read(JSON.stringify({ version: '2', remote: { 'https://deno.land/std@0.200.0/path/mod.ts': 'ab'.repeat(32) } }));
  assert.deepEqual([remote.packages, remote.edges, remote.losses], [[], [], ['roots']]);
});

test('deno returns an error value for malformed, unsupported and hostile input', () => {
  const simple = resource('simple-v4.lock');
  const deep = '{"version":"5","npm":{"a@1.0.0":' + '{"x":'.repeat(200) + '1' + '}'.repeat(200) + '}}';
  for (const text of ['', 'garbage', '{}', '[]', simple.slice(0, simple.length / 2), simple.replace('"version": "4"', '"version": "1"'),
    simple.replace('"version": "4"', '"version": 4'), simple.replace('"version": "4"', '"version": "6"'), deep,
    '{"version":"5","npm":{"bad":{}}}', '{"version":"5","npm":{"a@":{}}}', '{"version":"5","npm":{"a@1.0.0":{"dependencies":[7]}}}',
    '{"version":"5","jsr":{"@std/x@1.0.0":{"dependencies":"jsr:@std/y"}}}', '{"version":"5","specifiers":{"npm:a@1":1}}',
    '<<<<<<< HEAD\n{"version":"5"}\n=======\n{"version":"5"}\n>>>>>>> branch\n']) {
    const result = parse({ path: 'deno.lock', text });
    assert.ok('error' in result, text.slice(0, 80));
    assert.equal(result.error.code, 'invalid-input');
  }
  const hostile = read('{"version":"5","specifiers":{"npm:__proto__@1":"1.0.0","npm:constructor@1":"1.0.0"},'
    + '"npm":{"__proto__@1.0.0":{"integrity":"sha512-AAAA"},"constructor@1.0.0":{"integrity":"sha512-BBBB","dependencies":["__proto__"]}}}');
  assert.deepEqual(hostile.packages.map(pkg => [pkg.id, pkg.direct]), [['pkg:npm/__proto__@1.0.0', true], ['pkg:npm/constructor@1.0.0', true]]);
  assert.deepEqual(hostile.edges, [{ from: 'pkg:npm/constructor@1.0.0', to: 'pkg:npm/__proto__@1.0.0' }]);
});
