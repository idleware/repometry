import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { detect, parse } from '../../main/ts/index.js';
import type { LockGraph, LockInput } from '../../main/ts/index.js';

const resource = (name: string): string => readFileSync(new URL('../../../../src/test/resources/bun/' + name, import.meta.url), 'utf8');

function read(text: string, extra: Partial<LockInput> = {}): LockGraph {
  const graph = parse({ path: 'bun.lock', text, ...extra });
  if ('error' in graph) assert.fail(graph.error.message);
  return graph;
}

const rows = (graph: LockGraph) => graph.packages.map(({ id, version, source, groups, direct, line, endLine }) =>
  [id, version, source, groups.join('+'), direct, line, endLine]);
const byId = (graph: LockGraph, id: string) => graph.packages.find(pkg => pkg.id === id);
const targets = (graph: LockGraph, from: string) => graph.edges.filter(edge => edge.from === from).map(edge => edge.to);

test('bun reads the simple lockfile of both text generations', () => {
  assert.equal(detect('app/bun.lock', ''), 'bun');
  assert.equal(detect('app/bun.lockb', ''), undefined);
  for (const name of ['simple-v1.lock', 'simple-v2.lock']) {
    const graph = read(resource(name));
    const shift = name === 'simple-v2.lock' ? 1 : 0;
    assert.equal(graph.format, 'bun');
    assert.equal(graph.ecosystem, 'npm');
    assert.deepEqual(graph.roots, ['pkg:npm/case-simple']);
    assert.deepEqual(rows(graph), [
      ['pkg:npm/case-simple', undefined, 'path', '', false, 4 + shift, 10 + shift],
      ['pkg:npm/lodash@4.17.21', '4.17.21', 'registry', '', true, 13 + shift, 13 + shift],
      ['pkg:npm/ms@2.1.3', '2.1.3', 'registry', '', true, 15 + shift, 15 + shift],
    ]);
    assert.equal(byId(graph, 'pkg:npm/ms@2.1.3')?.integrity,
      'sha512-6FlzubTLZG3J2a/NVCAleEhjzq5oxgHyaCU9yYXvcLsvoVaHJq/s5xXI6/XXP6tz7R9xAOtHnSO/tXtF3WRTlA==');
    assert.deepEqual(graph.edges, [
      { from: 'pkg:npm/case-simple', to: 'pkg:npm/lodash@4.17.21' },
      { from: 'pkg:npm/case-simple', to: 'pkg:npm/ms@2.1.3' },
    ]);
    assert.deepEqual(graph.losses, ['licenses']);
  }
});

test('bun workspaces are roots that depend on each other and on shared packages', () => {
  const cross = read(resource('workspace-cross-refs-v1.lock'));
  assert.deepEqual(cross.roots, ['pkg:npm/case-workspace-cross-refs', 'pkg:npm/%40case-ws/app@1.0.0',
    'pkg:npm/%40case-ws/core@1.0.0', 'pkg:npm/%40case-ws/util@1.0.0']);
  assert.deepEqual(rows(cross), [
    ['pkg:npm/case-workspace-cross-refs', undefined, 'path', '', false, 4, 6],
    ['pkg:npm/%40case-ws/app@1.0.0', '1.0.0', 'path', '', false, 7, 14],
    ['pkg:npm/%40case-ws/core@1.0.0', '1.0.0', 'path', '', true, 15, 21],
    ['pkg:npm/%40case-ws/util@1.0.0', '1.0.0', 'path', '', true, 22, 29],
    ['pkg:npm/is-buffer@2.0.5', '2.0.5', 'registry', '', true, 38, 38],
    ['pkg:npm/ms@2.1.3', '2.1.3', 'registry', '', true, 40, 40],
  ]);
  assert.deepEqual(cross.edges, [
    { from: 'pkg:npm/%40case-ws/app@1.0.0', to: 'pkg:npm/%40case-ws/core@1.0.0' },
    { from: 'pkg:npm/%40case-ws/app@1.0.0', to: 'pkg:npm/%40case-ws/util@1.0.0' },
    { from: 'pkg:npm/%40case-ws/core@1.0.0', to: 'pkg:npm/ms@2.1.3' },
    { from: 'pkg:npm/%40case-ws/util@1.0.0', to: 'pkg:npm/%40case-ws/core@1.0.0' },
    { from: 'pkg:npm/%40case-ws/util@1.0.0', to: 'pkg:npm/is-buffer@2.0.5' },
  ]);
  const basic = read(resource('workspaces-basic-v2.lock'));
  assert.deepEqual(basic.roots, ['pkg:npm/case-workspaces-basic', 'pkg:npm/%40case-ws/a@0.0.0', 'pkg:npm/%40case-ws/b@0.0.0']);
  assert.equal(basic.packages.length, 4);
  assert.deepEqual(targets(basic, 'pkg:npm/%40case-ws/b@0.0.0'), ['pkg:npm/ms@2.1.3']);
  assert.deepEqual(basic.losses, ['licenses']);
});

test('bun resolves dependencies from the nested install path outwards', () => {
  const graph = read(resource('peers-multi-v2.lock'));
  assert.equal(graph.packages.length, 12);
  assert.equal(graph.edges.length, 18);
  // Workspace `a` installs React 17 under its own path while the top level holds React 18.
  assert.deepEqual(targets(graph, 'pkg:npm/%40case-peers-multi/a@0.0.0'), ['pkg:npm/react@17.0.2', 'pkg:npm/react-dom@17.0.2']);
  assert.deepEqual(targets(graph, 'pkg:npm/%40case-peers-multi/b@0.0.0'), ['pkg:npm/react@18.2.0', 'pkg:npm/react-dom@18.2.0']);
  assert.deepEqual(targets(graph, 'pkg:npm/react-dom@17.0.2'), ['pkg:npm/loose-envify@1.4.0', 'pkg:npm/object-assign@4.1.1',
    'pkg:npm/scheduler@0.20.2', 'pkg:npm/react@17.0.2']);
  assert.deepEqual(byId(graph, 'pkg:npm/react@17.0.2')?.line, 36);
  assert.ok(graph.packages.every(pkg => pkg.groups.length === 0));
});

test('bun reads a real workspace lockfile with dev, optional, git and nested packages', () => {
  const graph = read(resource('oven-sh-bun-v1.lock'));
  assert.equal(graph.packages.length, 150);
  assert.equal(graph.edges.length, 247);
  assert.deepEqual(graph.roots, ['pkg:npm/bun', 'pkg:npm/%40types/bun@1.2.2', 'pkg:npm/bun-types']);
  assert.deepEqual(graph.losses, ['licenses']);
  assert.equal(graph.packages.filter(pkg => pkg.direct === true).length, 15);
  const groups = new Map<string, number>();
  for (const pkg of graph.packages) groups.set(pkg.groups.join('+'), (groups.get(pkg.groups.join('+')) ?? 0) + 1);
  assert.deepEqual(Object.fromEntries(groups), { '': 5, 'dev+optional': 34, dev: 111 });
  assert.deepEqual(rows(graph).filter(([id]) => ['pkg:npm/bun', 'pkg:npm/%40types/node@25.0.0', 'pkg:npm/bun-tracestrings',
    'pkg:npm/typescript@6.0.2', 'pkg:npm/typescript@5.9.2', 'pkg:npm/%40esbuild/linux-x64@0.21.5', 'pkg:npm/undici-types@7.16.0'].includes(id as string)), [
    ['pkg:npm/bun', undefined, 'path', '', false, 5, 22],
    ['pkg:npm/%40esbuild/linux-x64@0.21.5', '0.21.5', 'registry', 'dev+optional', false, 75, 75],
    ['pkg:npm/%40types/node@25.0.0', '25.0.0', 'registry', '', true, 159, 159],
    ['pkg:npm/bun-tracestrings', undefined, 'git', 'dev', true, 171, 171],
    ['pkg:npm/typescript@6.0.2', '6.0.2', 'registry', 'dev', true, 305, 305],
    ['pkg:npm/undici-types@7.16.0', '7.16.0', 'registry', '', false, 309, 309],
    ['pkg:npm/typescript@5.9.2', '5.9.2', 'registry', 'dev', false, 331, 331],
  ]);
  assert.equal(byId(graph, 'pkg:npm/bun-tracestrings')?.integrity, undefined);
  assert.ok(targets(graph, 'pkg:npm/bun-tracestrings').includes('pkg:npm/typescript@5.9.2'));
  assert.ok(targets(graph, 'pkg:npm/bun-tracestrings').includes('pkg:npm/%40types/bun@1.2.2'));
  assert.deepEqual(targets(graph, 'pkg:npm/%40types/bun@1.2.2'), ['pkg:npm/bun-types']);
});

test('bun reads the early lockfileVersion 0 and names an unnamed root from its manifest', () => {
  const text = resource('3d-multiplayer-base-v0.lock');
  const unnamed = read(text);
  assert.equal(unnamed.packages.length, 93);
  assert.equal(unnamed.edges.length, 117);
  assert.deepEqual(unnamed.roots, ['pkg:npm/base3dmulti-client@0.0.1', 'pkg:npm/base3dmulti-server@1.0.0', 'pkg:npm/base3dmulti-shared@1.0.0']);
  assert.deepEqual(unnamed.losses, ['roots', 'licenses']);
  assert.deepEqual(byId(unnamed, 'pkg:npm/sass@1.64.1')?.groups, ['dev']);
  assert.deepEqual(byId(unnamed, 'pkg:npm/mitt@3.0.1')?.groups, []);
  assert.deepEqual(targets(unnamed, 'pkg:npm/base3dmulti-server@1.0.0'),
    ['pkg:npm/%40types/bun@1.1.14', 'pkg:npm/base3dmulti-shared@1.0.0', 'pkg:npm/mitt@3.0.1']);
  const named = read(text, { path: 'repo/bun.lock', manifests: { 'repo/package.json': '{"name": "base3dmulti", "version": "2.0.0"}' } });
  assert.deepEqual(named.roots[0], 'pkg:npm/base3dmulti@2.0.0');
  assert.deepEqual(rows(named)[0], ['pkg:npm/base3dmulti@2.0.0', undefined, 'path', '', false, 4, 4]);
  assert.deepEqual(named.losses, ['licenses']);
});

const groupsLock = `{
  // Bun writes JSONC: trailing commas, and comments are allowed.
  "lockfileVersion": 1,
  "workspaces": {
    "": {
      "name": "app",
      "dependencies": { "a": "^1", "alias": "npm:b@^2", "local": "file:./local", },
      "devDependencies": { "d": "^1", "o": "^1", },
      "optionalDependencies": { "o": "^1", "missing-platform": "^1", },
      "peerDependencies": { "p": "^1", },
    },
  },
  /* packages */
  "packages": {
    "a": ["a@1.0.0", "", { "dependencies": { "shared": "^1" }, "peerDependencies": { "q": "^1", "absent": "^1" }, "optionalPeers": ["q"] }, "sha512-AAAA"],
    "alias": ["b@2.0.0", "https://registry.npmjs.org/b/-/b-2.0.0.tgz", {}, "sha512-BBBB"],
    "d": ["d@1.0.0", "", { "dependencies": { "shared": "^2", "devonly": "^1" } }, "sha512-DDDD"],
    "devonly": ["devonly@1.0.0", "", {}, "sha512-EEEE"],
    "o": ["o@1.0.0", "", { "dependencies": { "devopt": "^1" } }, "sha512-FFFF"],
    "devopt": ["devopt@1.0.0", "", {}, "sha512-GGGG"],
    "p": ["p@1.0.0", "", {}, "sha512-HHHH"],
    "q": ["q@1.0.0", "", {}, "sha512-IIII"],
    "shared": ["shared@1.0.0", "", {}, "sha512-JJJJ"],
    "local": ["local@file:./local", { "dependencies": { "shared": "^1" } }],
    "d/shared": ["shared@2.0.0", "https://npm.example.com/shared/-/shared-2.0.0.tgz", {}, "sha512-KKKK"],
    "b-cjs": ["b@2.0.0", "https://registry.npmjs.org/b/-/b-2.0.0.tgz", {}, "sha512-BBBB"],
  },
}`;

test('bun derives npm groups from root declarations and edge kinds', () => {
  const graph = read(groupsLock, { detectPublicRegistry: true });
  assert.deepEqual(graph.roots, ['pkg:npm/app']);
  assert.deepEqual(rows(graph), [
    ['pkg:npm/app', undefined, 'path', '', false, 5, 11],
    ['pkg:npm/a@1.0.0', '1.0.0', 'registry', '', true, 15, 15],
    ['pkg:npm/b@2.0.0', '2.0.0', 'registry', '', true, 16, 16],
    ['pkg:npm/d@1.0.0', '1.0.0', 'registry', 'dev', true, 17, 17],
    ['pkg:npm/devonly@1.0.0', '1.0.0', 'registry', 'dev', false, 18, 18],
    ['pkg:npm/o@1.0.0', '1.0.0', 'registry', 'devOptional', true, 19, 19],
    ['pkg:npm/devopt@1.0.0', '1.0.0', 'registry', 'devOptional', false, 20, 20],
    ['pkg:npm/p@1.0.0', '1.0.0', 'registry', 'peer', true, 21, 21],
    ['pkg:npm/q@1.0.0', '1.0.0', 'registry', 'optional+peer', false, 22, 22],
    ['pkg:npm/shared@1.0.0', '1.0.0', 'registry', '', false, 23, 23],
    ['pkg:npm/local', undefined, 'path', '', true, 24, 24],
    ['pkg:npm/shared@2.0.0', '2.0.0', 'registry', 'dev', false, 25, 25],
  ]);
  assert.equal(byId(graph, 'pkg:npm/b@2.0.0')?.publicRegistry, true);
  assert.equal(byId(graph, 'pkg:npm/a@1.0.0')?.publicRegistry, undefined);
  assert.equal(byId(graph, 'pkg:npm/a@1.0.0')?.integrity, 'sha512-AAAA');
  assert.deepEqual(targets(graph, 'pkg:npm/d@1.0.0'), ['pkg:npm/shared@2.0.0', 'pkg:npm/devonly@1.0.0']);
  assert.deepEqual(targets(graph, 'pkg:npm/a@1.0.0'), ['pkg:npm/shared@1.0.0', 'pkg:npm/q@1.0.0']);
  assert.deepEqual(targets(graph, 'pkg:npm/local'), ['pkg:npm/shared@1.0.0']);
  // Missing optional and peer dependencies are not gaps.
  assert.deepEqual(graph.losses, ['licenses']);
});

test('bun keeps distinct resolutions of one name and version apart and reports missing dependencies', () => {
  const graph = read(`{
    "lockfileVersion": 1,
    "workspaces": {
      "": { "name": "app", "dependencies": { "x": "1.0.0", "y": "1.0.0", "z": "workspace:*" } },
      "packages/z": { "name": "x", "version": "1.0.0", "dependencies": { "gone": "^1" } },
    },
    "packages": {
      "x": ["x@1.0.0", "", {}, "sha512-AAAA"],
      "y": ["y@1.0.0", "", { "dependencies": { "x": "1.0.0" } }, "sha512-BBBB"],
      "y/x": ["x@1.0.0", "https://npm.example.com/x/-/x-1.0.0.tgz", {}, "sha512-CCCC"],
      "z": ["x@workspace:packages/z"],
      "g": ["g@github:owner/g#abc1234", {}, "owner-g-abc1234"],
      "h": ["h@https://example.com/h.tgz", {}],
      "u": ["u@nonsense", {}],
    },
  }`);
  assert.deepEqual(graph.packages.map(pkg => [pkg.id, pkg.source]), [
    ['pkg:npm/app', 'path'],
    ['pkg:npm/x@1.0.0?path=packages%2Fz', 'path'],
    ['pkg:npm/x@1.0.0', 'registry'],
    ['pkg:npm/y@1.0.0', 'registry'],
    ['pkg:npm/x@1.0.0?download_url=https%3A%2F%2Fnpm.example.com%2Fx%2F-%2Fx-1.0.0.tgz', 'registry'],
    ['pkg:npm/g', 'git'],
    ['pkg:npm/h', 'url'],
    ['pkg:npm/u', 'unknown'],
  ]);
  assert.deepEqual(targets(graph, 'pkg:npm/y@1.0.0'), ['pkg:npm/x@1.0.0?download_url=https%3A%2F%2Fnpm.example.com%2Fx%2F-%2Fx-1.0.0.tgz']);
  assert.deepEqual(targets(graph, 'pkg:npm/app'), ['pkg:npm/x@1.0.0', 'pkg:npm/y@1.0.0', 'pkg:npm/x@1.0.0?path=packages%2Fz']);
  assert.deepEqual(graph.losses, ['edges', 'licenses']);
});

test('bun returns an error value for malformed, truncated and hostile input', () => {
  const simple = resource('simple-v1.lock');
  const deep = '{"lockfileVersion":1,"workspaces":{},"packages":{"a":["a@1.0.0","",' + '['.repeat(200) + ']'.repeat(200) + ']}}';
  const longKey = Array.from({ length: 40 }, () => 'a').join('/');
  for (const text of ['', 'garbage', '{}', simple.slice(0, simple.length / 2), simple.replace('"lockfileVersion": 1', '"lockfileVersion": 3'),
    simple.replace('"lockfileVersion": 1', '"lockfileVersion": "1"'), simple.replace('"workspaces"', '"workspace"'),
    simple.replace('["ms@2.1.3"', '[42'), simple.replace('"ms": ["ms@2.1.3", ""', '"ms": ["ms@", ""'), deep,
    `{"lockfileVersion":1,"workspaces":{},"packages":{"${longKey}":["a@1.0.0","",{}]}}`,
    '{"lockfileVersion":1,"workspaces":{"":{"name":7}},"packages":{}}', '{"lockfileVersion":1,"workspaces":{},"packages":{"x":{"version":"1"}}}']) {
    const result = parse({ path: 'bun.lock', text });
    assert.ok('error' in result, text.slice(0, 80));
    assert.equal(result.error.code, 'invalid-input');
  }
  const hostile = read('{"lockfileVersion":1,"workspaces":{"":{"name":"app","dependencies":{"__proto__":"1","constructor":"1"}}},'
    + '"packages":{"__proto__":["__proto__@1.0.0","",{}],"constructor":["constructor@1.0.0","",{"dependencies":{"__proto__":"1"}}]}}');
  assert.deepEqual(hostile.packages.map(pkg => [pkg.id, pkg.direct]), [
    ['pkg:npm/app', false], ['pkg:npm/__proto__@1.0.0', true], ['pkg:npm/constructor@1.0.0', true]]);
  assert.deepEqual(targets(hostile, 'pkg:npm/constructor@1.0.0'), ['pkg:npm/__proto__@1.0.0']);
});
