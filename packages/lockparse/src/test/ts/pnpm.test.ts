import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { detect, parse } from '../../main/ts/index.js';
import type { LockGraph, LockInput } from '../../main/ts/index.js';

const resources = new URL('../../../../src/test/fixtures/pnpm/', import.meta.url);
const resource = (name: string) => readFileSync(new URL(name, resources), 'utf8');
const sha = 'sha512-' + 'A'.repeat(86) + '==';
const commit = '0123456789abcdef0123456789abcdef01234567';

function read(input: LockInput): LockGraph {
  const graph = parse(input);
  assert.ok(!('error' in graph), 'error' in graph ? graph.error.message : '');
  return graph;
}

function lock(text: string, manifests?: Record<string, string>): LockGraph {
  return read({ path: 'web/pnpm-lock.yaml', text, ...(manifests ? { manifests } : {}) });
}

function rows(graph: LockGraph) {
  return graph.packages.map(({ id, version, source, direct, groups, line, endLine }) => [id, version, source, direct, groups, line, endLine]);
}

function pick(graph: LockGraph, id: string) {
  const found = graph.packages.find(pkg => pkg.id === id);
  assert.ok(found, id);
  return found;
}

function targets(graph: LockGraph, from: string): string[] {
  return graph.edges.filter(edge => edge.from === from).map(({ to }) => to);
}

const v9 = [
  '---',
  'lockfileVersion: \'9.0\'',
  'importers:',
  '  .:',
  '    configDependencies: {}',
  '    packageManagerDependencies:',
  '      pnpm: {specifier: 10.0.0, version: 10.0.0}',
  'packages:',
  '  pnpm@10.0.0:',
  `    resolution: {integrity: ${sha}}`,
  'snapshots:',
  '  pnpm@10.0.0: {}',
  '---',
  'lockfileVersion: \'9.0\'',
  '',
  'catalogs:',
  '  default:',
  '    react: {specifier: ^18.2.0, version: 18.2.0}',
  '',
  'importers:',
  '',
  '  .:',
  '    dependencies:',
  '      react:',
  '        specifier: \'catalog:\'',
  '        version: 18.2.0',
  '      react-dom:',
  '        specifier: ^18.2.0',
  '        version: 18.2.0(react@18.2.0)',
  '      legacy:',
  '        specifier: npm:old-name@^1.0.0',
  '        version: old-name@1.0.0',
  '      local:',
  '        specifier: file:vendor/local',
  '        version: file:vendor/local',
  '    devDependencies:',
  '      \'@scope/tool\':',
  '        specifier: github:owner/tool',
  `        version: git+https://github.com/owner/tool.git#${commit}`,
  '      sheet:',
  '        specifier: https://cdn.example.com/sheet-1.0.0.tgz',
  '        version: https://cdn.example.com/sheet-1.0.0.tgz',
  '      lib:',
  '        specifier: workspace:*',
  '        version: link:packages/lib',
  '    optionalDependencies:',
  '      fsevents:',
  '        specifier: ^2.3.2',
  '        version: 2.3.3',
  '',
  '  packages/lib:',
  '    dependencies:',
  '      react: {specifier: ^17.0.0, version: 17.0.2}',
  '      react-dom: {specifier: ^18.2.0, version: 18.2.0(react@17.0.2)} # a second peer variant',
  '',
  'packages:',
  '',
  `  '@scope/tool@git+https://github.com/owner/tool.git#${commit}':`,
  `    resolution: {commit: ${commit}, repo: 'https://github.com/owner/tool.git', type: git}`,
  '    version: 2.0.0',
  '',
  '  fsevents@2.3.3:',
  `    resolution: {integrity: ${sha}}`,
  '    engines: {node: ^8.16.0 || ^10.6.0 || >=11.0.0}',
  '    os: [darwin]',
  '',
  '  helper@1.0.0:',
  `    resolution: {integrity: ${sha}, tarball: https://registry.npmjs.org/helper/-/helper-1.0.0.tgz}`,
  '    peerDependencies:',
  '      peer-only: ^1.0.0',
  '',
  '  local@file:vendor/local:',
  '    resolution: {directory: vendor/local, type: directory}',
  '',
  '  old-name@1.0.0:',
  `    resolution: {integrity: "${sha}"}`,
  '    deprecated: |-',
  '      Renamed: use new-name.',
  '',
  '      See the changelog.',
  '',
  '  peer-only@1.0.0:',
  `    resolution: {integrity: ${sha}}`,
  '',
  '  react-dom@18.2.0:',
  `    resolution: {integrity: ${sha}}`,
  '    peerDependencies:',
  '      react: ^18.2.0',
  '',
  '  react@17.0.2:',
  `    resolution: {integrity: ${sha}}`,
  '',
  '  react@18.2.0:',
  `    resolution: {integrity: ${sha}}`,
  '',
  '  shared@1.0.0:',
  `    resolution: {integrity: ${sha}}`,
  '',
  '  sheet@https://cdn.example.com/sheet-1.0.0.tgz:',
  '    resolution: {tarball: https://cdn.example.com/sheet-1.0.0.tgz}',
  '    version: 1.0.0',
  '',
  'snapshots:',
  '',
  `  '@scope/tool@git+https://github.com/owner/tool.git#${commit}':`,
  '    dependencies:',
  '      helper: 1.0.0(peer-only@1.0.0)',
  '',
  '  fsevents@2.3.3:',
  '    dependencies:',
  '      shared: 1.0.0',
  '    optional: true',
  '',
  '  helper@1.0.0(peer-only@1.0.0):',
  '    dependencies:',
  '      peer-only: 1.0.0',
  '',
  '  local@file:vendor/local:',
  '    dependencies:',
  '      lib: link:packages/lib',
  '',
  '  old-name@1.0.0: {}',
  '',
  '  "peer-only@1.0.0": {}',
  '',
  '  react-dom@18.2.0(react@17.0.2):',
  '    dependencies:',
  '      react: 17.0.2',
  '',
  '  ? react-dom@18.2.0(react@18.2.0)',
  '  : dependencies:',
  '      react: 18.2.0',
  '',
  '  react@17.0.2: {}',
  '',
  '  react@18.2.0: {}',
  '',
  '  shared@1.0.0: {}',
  '',
  '  sheet@https://cdn.example.com/sheet-1.0.0.tgz:',
  '    dependencies:',
  '      shared: 1.0.0',
  '      missing: 9.9.9',
  '',
].join('\n');

const v6 = [
  'lockfileVersion: \'6.0\'',
  '',
  'dependencies:',
  '  \'@types/react\':',
  '    specifier: ^17.0.0',
  '    version: 17.0.80',
  '  layouts:',
  '    specifier: file:layouts',
  '    version: file:layouts',
  '  legacy:',
  '    specifier: npm:old-name@^1.0.0',
  '    version: /old-name@1.0.0',
  '  react:',
  '    specifier: ^17.0.2',
  '    version: 17.0.2',
  '  react-redux:',
  '    specifier: ^8.0.0',
  '    version: 8.1.3(@types/react@17.0.80)(react@17.0.2)',
  '',
  'devDependencies:',
  '  tool:',
  '    specifier: github:owner/tool',
  `    version: github.com/owner/tool/${commit}`,
  '',
  'optionalDependencies:',
  '  fsevents:',
  '    specifier: ^2.3.2',
  '    version: 2.3.3',
  '',
  'packages:',
  '',
  '  /@types/react@17.0.80:',
  `    resolution: {integrity: ${sha}, tarball: https://registry.npmjs.org/@types/react/-/react-17.0.80.tgz}`,
  '    dev: false',
  '',
  '  /fsevents@2.3.3:',
  `    resolution: {integrity: ${sha}}`,
  '    os: [darwin]',
  '    requiresBuild: true',
  '    dev: false',
  '    optional: true',
  '',
  '  /helper@1.0.0:',
  `    resolution: {integrity: ${sha}}`,
  '    dev: true',
  '    optional: true',
  '',
  '  /old-name@1.0.0:',
  `    resolution: {integrity: ${sha}}`,
  '',
  '  /react-redux@8.1.3(@types/react@17.0.80)(react@17.0.2):',
  `    resolution: {integrity: ${sha}}`,
  '    peerDependencies:',
  '      \'@types/react\': ^16.8 || ^17.0 || ^18.0',
  '      react: ^16.8 || ^17.0 || ^18.0',
  '    peerDependenciesMeta:',
  '      \'@types/react\':',
  '        optional: true',
  '    dependencies:',
  '      \'@types/react\': 17.0.80',
  '      react: 17.0.2',
  '    dev: false',
  '',
  '  /react@17.0.2:',
  '    resolution:',
  `      integrity: ${sha}`,
  '    dev: false',
  '',
  '  file:layouts:',
  '    resolution: {directory: layouts, type: directory}',
  '    name: layouts',
  '    dependencies:',
  '      react: 17.0.2',
  '    dev: false',
  '',
  `  github.com/owner/tool/${commit}:`,
  `    resolution: {tarball: https://codeload.github.com/owner/tool/tar.gz/${commit}}`,
  '    name: tool',
  '    version: 2.0.0',
  '    optionalDependencies:',
  '      helper: 1.0.0',
  '    dev: true',
  '',
].join('\n');

const v5 = [
  'lockfileVersion: 5.4',
  '',
  'importers:',
  '',
  '  .:',
  '    specifiers:',
  '      \'@emotion/react\': ^11.0.0',
  '      ui: workspace:*',
  '    dependencies:',
  '      \'@emotion/react\': 11.11.4_@types+react@18.2.0+react@18.2.0',
  '      ui: link:packages/ui',
  '',
  '  packages/ui:',
  '    specifiers:',
  '      \'@emotion/react\': ^11.0.0',
  '      alias: npm:real@^1.0.0',
  '      tool: github:owner/tool',
  '    dependencies:',
  '      \'@emotion/react\': 11.11.4_3vhzwgkrv5xbdi2wvdmlpcr6kq',
  '      alias: /real/1.0.0',
  '    devDependencies:',
  `      tool: github.com/owner/tool/${commit}`,
  '',
  'packages:',
  '',
  '  /@emotion/react/11.11.4_3vhzwgkrv5xbdi2wvdmlpcr6kq:',
  `    resolution: {integrity: ${sha}}`,
  '    peerDependencies:',
  '      \'@types/react\': \'*\'',
  '      react: \'>=16.8.0\'',
  '    dependencies:',
  '      \'@types/react\': 18.2.0',
  '      react: 18.2.0',
  '    dev: false',
  '',
  '  /@emotion/react/11.11.4_@types+react@18.2.0+react@18.2.0:',
  `    resolution: {integrity: ${sha}}`,
  '    peerDependencies:',
  '      \'@types/react\': \'*\'',
  '      react: \'>=16.8.0\'',
  '    dependencies:',
  '      \'@types/react\': 18.2.0',
  '      react: 18.2.0',
  '    dev: false',
  '',
  '  /@types/react/18.2.0:',
  `    resolution: {integrity: ${sha}}`,
  '    dev: false',
  '',
  '  /react/18.2.0:',
  `    resolution: {integrity: ${sha}}`,
  '    dev: false',
  '',
  '  /real/1.0.0:',
  `    resolution: {integrity: ${sha}}`,
  '    dev: false',
  '',
  `  github.com/owner/tool/${commit}:`,
  `    resolution: {tarball: https://codeload.github.com/owner/tool/tar.gz/${commit}}`,
  '    name: tool',
  '    version: 2.0.0',
  '    dev: true',
  '',
].join('\n');

const app = 'pkg:npm/.';
const lib = 'pkg:npm/packages%2Flib';
const tool = 'pkg:npm/%40scope/tool@2.0.0';
const dom17 = 'pkg:npm/react-dom@18.2.0?peers=(react%4017.0.2)';
const dom18 = 'pkg:npm/react-dom@18.2.0?peers=(react%4018.2.0)';

test('pnpm 9 reads snapshots as packages with npm groups, sources, aliases and peer variants', () => {
  assert.equal(detect('web/pnpm-lock.yaml', v9), 'pnpm');
  const graph = lock(v9);
  assert.equal(graph.format, 'pnpm');
  assert.equal(graph.ecosystem, 'npm');
  assert.deepEqual(graph.roots, [app, lib]);
  assert.deepEqual(rows(graph), [
    [app, undefined, 'path', false, [], 22, 49],
    [lib, undefined, 'path', true, [], 51, 54],
    [tool, '2.0.0', 'git', true, ['dev'], 105, 107],
    ['pkg:npm/fsevents@2.3.3', '2.3.3', 'registry', true, ['optional'], 109, 112],
    ['pkg:npm/helper@1.0.0', '1.0.0', 'registry', false, ['dev'], 114, 116],
    ['pkg:npm/local', undefined, 'path', true, [], 118, 120],
    ['pkg:npm/old-name@1.0.0', '1.0.0', 'registry', true, [], 122, 122],
    ['pkg:npm/peer-only@1.0.0', '1.0.0', 'registry', false, ['dev', 'peer'], 124, 124],
    [dom17, '18.2.0', 'registry', true, [], 126, 128],
    [dom18, '18.2.0', 'registry', true, [], 130, 132],
    ['pkg:npm/react@17.0.2', '17.0.2', 'registry', true, [], 134, 134],
    ['pkg:npm/react@18.2.0', '18.2.0', 'registry', true, [], 136, 136],
    ['pkg:npm/shared@1.0.0', '1.0.0', 'registry', false, ['devOptional'], 138, 138],
    ['pkg:npm/sheet@1.0.0', '1.0.0', 'url', true, ['dev'], 140, 143],
  ]);
  assert.deepEqual(targets(graph, app), ['pkg:npm/react@18.2.0', dom18, 'pkg:npm/old-name@1.0.0', 'pkg:npm/local', tool,
    'pkg:npm/sheet@1.0.0', lib, 'pkg:npm/fsevents@2.3.3']);
  assert.deepEqual(targets(graph, lib), ['pkg:npm/react@17.0.2', dom17]);
  assert.deepEqual(targets(graph, 'pkg:npm/local'), [lib]);
  assert.deepEqual(targets(graph, dom17), ['pkg:npm/react@17.0.2']);
  assert.deepEqual(targets(graph, 'pkg:npm/sheet@1.0.0'), ['pkg:npm/shared@1.0.0']);
  assert.equal(graph.edges.length, 17);
  assert.equal(pick(graph, 'pkg:npm/fsevents@2.3.3').integrity, sha);
  assert.equal(pick(graph, tool).integrity, undefined);
  assert.equal(pick(graph, tool).sourceRevision, undefined);
  assert.equal(pick(graph, 'pkg:npm/helper@1.0.0').publicRegistry, undefined);
  // The unresolved `missing` reference of sheet is skipped and reported.
  assert.deepEqual(graph.losses, ['edges', 'licenses']);
});

test('pnpm names roots from the manifests beside the lockfile and keeps local evidence on request', () => {
  const graph = read({ path: 'web/pnpm-lock.yaml', text: v9, detectPublicRegistry: true, recordLocalPackageEvidence: true,
    manifests: { 'web/package.json': '{"name": "app", "version": "1.0.0"}', 'web/packages/lib/package.json': '{"name": "@acme/lib"}',
      'package.json': '{"name": "outer"}' } });
  assert.deepEqual(graph.roots, ['pkg:npm/app@1.0.0', 'pkg:npm/%40acme/lib']);
  assert.deepEqual(graph.packages.slice(0, 2).map(({ name, version }) => [name, version]), [['app', '1.0.0'], ['@acme/lib', undefined]]);
  assert.deepEqual(targets(graph, 'pkg:npm/local'), ['pkg:npm/%40acme/lib']);
  assert.equal(pick(graph, tool).sourceRevision, commit);
  assert.equal(pick(graph, 'pkg:npm/helper@1.0.0').publicRegistry, true);
  assert.equal(pick(graph, 'pkg:npm/fsevents@2.3.3').publicRegistry, undefined);
  const invalid = read({ path: 'web/pnpm-lock.yaml', text: v9, manifests: { 'web/package.json': '{"name": "../x"', 'web/packages/lib/package.json': '[]' } });
  assert.deepEqual(invalid.roots, [app, lib]);
});

test('pnpm 6 reads slash keys, local and git keys, aliases and the recorded dev and optional flags', () => {
  const graph = lock(v6);
  assert.deepEqual(graph.roots, [app]);
  assert.deepEqual(rows(graph), [
    [app, undefined, 'path', false, [], 3, 28],
    ['pkg:npm/%40types/react@17.0.80', '17.0.80', 'registry', true, [], 32, 34],
    ['pkg:npm/fsevents@2.3.3', '2.3.3', 'registry', true, ['optional'], 36, 41],
    ['pkg:npm/helper@1.0.0', '1.0.0', 'registry', false, ['dev', 'optional'], 43, 46],
    ['pkg:npm/old-name@1.0.0', '1.0.0', 'registry', true, [], 48, 49],
    ['pkg:npm/react-redux@8.1.3', '8.1.3', 'registry', true, [], 51, 62],
    ['pkg:npm/react@17.0.2', '17.0.2', 'registry', true, [], 64, 67],
    ['pkg:npm/layouts', undefined, 'path', true, [], 69, 74],
    ['pkg:npm/tool@2.0.0', '2.0.0', 'git', true, ['dev'], 76, 82],
  ]);
  assert.deepEqual(targets(graph, 'pkg:npm/react-redux@8.1.3'), ['pkg:npm/%40types/react@17.0.80', 'pkg:npm/react@17.0.2']);
  assert.deepEqual(targets(graph, 'pkg:npm/layouts'), ['pkg:npm/react@17.0.2']);
  assert.deepEqual(targets(graph, 'pkg:npm/tool@2.0.0'), ['pkg:npm/helper@1.0.0']);
  assert.equal(graph.edges.length, 11);
  assert.equal(pick(graph, 'pkg:npm/react@17.0.2').integrity, sha);
  assert.deepEqual(graph.losses, ['licenses']);
});

test('pnpm 5 reads underscore peer suffixes, hashed peer sets, aliases and git keys', () => {
  const graph = lock(v5);
  const hashed = 'pkg:npm/%40emotion/react@11.11.4?peers=3vhzwgkrv5xbdi2wvdmlpcr6kq';
  const named = 'pkg:npm/%40emotion/react@11.11.4?peers=%40types%2Breact%4018.2.0%2Breact%4018.2.0';
  const ui = 'pkg:npm/packages%2Fui';
  assert.deepEqual(graph.roots, [app, ui]);
  assert.deepEqual(rows(graph), [
    [app, undefined, 'path', false, [], 5, 11],
    [ui, undefined, 'path', true, [], 13, 22],
    [hashed, '11.11.4', 'registry', true, [], 26, 34],
    [named, '11.11.4', 'registry', true, [], 36, 44],
    ['pkg:npm/%40types/react@18.2.0', '18.2.0', 'registry', false, ['peer'], 46, 48],
    ['pkg:npm/react@18.2.0', '18.2.0', 'registry', false, ['peer'], 50, 52],
    ['pkg:npm/real@1.0.0', '1.0.0', 'registry', true, [], 54, 56],
    ['pkg:npm/tool@2.0.0', '2.0.0', 'git', true, ['dev'], 58, 62],
  ]);
  assert.deepEqual(targets(graph, app), [named, ui]);
  assert.deepEqual(targets(graph, ui), [hashed, 'pkg:npm/real@1.0.0', 'pkg:npm/tool@2.0.0']);
  assert.deepEqual(targets(graph, hashed), ['pkg:npm/%40types/react@18.2.0', 'pkg:npm/react@18.2.0']);
  assert.equal(graph.edges.length, 9);
  assert.deepEqual(graph.losses, ['licenses']);
});

const generations = ['v5', 'v6', 'v9'] as const;

test('pnpm 5, 6 and 9 agree on the same projects', () => {
  for (const version of generations) {
    const simple = lock(resource(version + '/simple.yaml'));
    assert.deepEqual(simple.roots, [app]);
    assert.deepEqual(simple.packages.map(({ id, direct, groups }) => [id, direct, groups]), [
      [app, false, []], ['pkg:npm/lodash@4.17.21', true, []], ['pkg:npm/ms@2.1.3', true, []]]);
    assert.equal(simple.packages[1]!.integrity,
      'sha512-v2kDEe57lecTulaDIuNTPy3Ry4gLGJ6Z1O3vE1krgXZNrsQ+LFTGHVxVjcXPs17LhbZVGedAJv8XZ1tvj5FvSg==');
    assert.deepEqual(simple.losses, ['licenses']);

    const peers = lock(resource(version + '/peers-multi.yaml'));
    assert.deepEqual(peers.roots, [app, 'pkg:npm/packages%2Fa', 'pkg:npm/packages%2Fb']);
    assert.equal(peers.packages.length, 12);
    assert.equal(peers.edges.length, 18);
    assert.deepEqual(peers.packages.filter(pkg => pkg.direct === true).map(({ id }) => id), ['pkg:npm/react-dom@17.0.2',
      'pkg:npm/react-dom@18.2.0', 'pkg:npm/react@17.0.2', 'pkg:npm/react@18.2.0']);
    assert.deepEqual(targets(peers, 'pkg:npm/react-dom@17.0.2'), ['pkg:npm/loose-envify@1.4.0', 'pkg:npm/object-assign@4.1.1',
      'pkg:npm/react@17.0.2', 'pkg:npm/scheduler@0.20.2']);
    assert.deepEqual(targets(peers, 'pkg:npm/packages%2Fb'), ['pkg:npm/react@18.2.0', 'pkg:npm/react-dom@18.2.0']);
    assert.ok(peers.packages.every(pkg => pkg.groups.length === 0));

    const workspace = lock(resource(version + '/workspace-cross-refs.yaml'));
    const [, appRoot, core, util] = workspace.roots;
    assert.deepEqual(workspace.roots, [app, 'pkg:npm/packages%2Fapp', 'pkg:npm/packages%2Fcore', 'pkg:npm/packages%2Futil']);
    assert.deepEqual(targets(workspace, appRoot!), [core, util]);
    assert.deepEqual(targets(workspace, util!), [core, 'pkg:npm/is-buffer@2.0.5']);
    assert.deepEqual(workspace.packages.map(({ direct }) => direct), [false, false, true, true, true, true]);
  }
  const lines = generations.map(version => {
    const graph = lock(resource(version + '/peers-multi.yaml'));
    return [graph.packages[1]!.line, graph.packages[1]!.endLine, pick(graph, 'pkg:npm/react-dom@17.0.2').line,
      pick(graph, 'pkg:npm/react-dom@17.0.2').endLine];
  });
  assert.deepEqual(lines, [[8, 14, 42, 51], [11, 18, 47, 56], [11, 18, 76, 81]]);
  assert.deepEqual(lock(resource('v6/deps-with-scopes.yaml')).packages.map(({ id }) => id), [app,
    'pkg:npm/%40sindresorhus/is@6.3.1', 'pkg:npm/%40types/node@20.11.30', 'pkg:npm/ms@2.1.3', 'pkg:npm/undici-types@5.26.5']);
});

test('pnpm 5 real-world lockfile keeps the recorded flags', () => {
  // ant-design-vue-pro (MIT), trimmed to the closure of 18 direct dependencies.
  const graph = lock(resource('v5/ant-design-vue-pro.yaml'));
  assert.equal(graph.packages.length, 432);
  assert.equal(graph.edges.length, 642);
  assert.deepEqual(graph.roots, [app]);
  assert.equal(graph.packages.filter(pkg => pkg.direct === true).length, 18);
  assert.deepEqual(histogram(graph), { '': 202, dev: 221, peer: 3, 'dev+optional': 5, optional: 1 });
  assert.deepEqual(rows(graph).filter(([id]) => ['pkg:npm/ant-design-vue@1.7.8', 'pkg:npm/vue@2.7.10',
    'pkg:npm/resize-observer-polyfill@1.5.1'].includes(id as string)), [
    ['pkg:npm/ant-design-vue@1.7.8', '1.7.8', 'registry', true, [], 505, 544],
    ['pkg:npm/resize-observer-polyfill@1.5.1', '1.5.1', 'registry', false, [], 2199, 2201],
    ['pkg:npm/vue@2.7.10', '2.7.10', 'registry', true, [], 2741, 2745],
  ]);
  assert.deepEqual(targets(graph, 'pkg:npm/vue@2.7.10'), ['pkg:npm/%40vue/compiler-sfc@2.7.10', 'pkg:npm/csstype@3.1.0']);
  assert.equal(graph.packages.filter(pkg => pkg.id.includes('?')).length, 2);
  assert.deepEqual(graph.losses, ['licenses']);
});

test('pnpm 6 real-world workspace lockfile', () => {
  // type-challenges (MIT).
  const graph = lock(resource('v6/type-challenges.yaml'));
  assert.equal(graph.packages.length, 415);
  assert.equal(graph.edges.length, 682);
  assert.deepEqual(graph.roots, [app, 'pkg:npm/scripts', 'pkg:npm/utils']);
  assert.deepEqual(histogram(graph), { '': 92, dev: 282, 'dev+peer': 17, optional: 24 });
  assert.deepEqual(rows(graph).filter(([id]) => ['pkg:npm/utils', 'pkg:npm/fsevents@2.3.3', 'pkg:npm/typescript@5.3.3']
    .includes(id as string)), [
    ['pkg:npm/utils', undefined, 'path', true, [], 110, 114],
    ['pkg:npm/fsevents@2.3.3', '2.3.3', 'registry', false, ['optional'], 2021, 2027],
    ['pkg:npm/typescript@5.3.3', '5.3.3', 'registry', true, ['dev'], 3027, 3031],
  ]);
  assert.deepEqual(targets(graph, 'pkg:npm/utils'), ['pkg:npm/typescript@5.3.3']);
  assert.ok(targets(graph, app).includes('pkg:npm/utils'));
  assert.deepEqual(graph.losses, ['licenses']);
});

test('pnpm 9 real-world workspace lockfile with catalogs and member manifests', () => {
  // vuejs/core (MIT) with its workspace members' package.json files.
  const folder = new URL('v9/vuejs-core/', resources);
  const manifests: Record<string, string> = {};
  const collect = (directory: string) => {
    for (const name of readdirSync(new URL(directory, folder))) {
      const path = directory + name;
      if (statSync(new URL(path, folder)).isDirectory()) collect(path + '/');
      // Fixture manifests and lockfiles carry a .txt suffix, so no tool mistakes them for this repository's own.
      else if (name === 'package.json.txt') manifests['vuejs-core/' + path.slice(0, -4)] = readFileSync(new URL(path, folder), 'utf8');
    }
  };
  collect('');
  assert.equal(Object.keys(manifests).length, 18);
  const graph = read({ path: 'vuejs-core/pnpm-lock.yaml', text: readFileSync(new URL('pnpm-lock.yaml.txt', folder), 'utf8'), manifests });
  assert.equal(graph.packages.length, 696);
  assert.equal(graph.edges.length, 1058);
  assert.equal(graph.roots.length, 18);
  assert.deepEqual(graph.roots.slice(0, 6), [app, 'pkg:npm/dts-built-test@0.0.0', 'pkg:npm/dts-test@0.0.0',
    'pkg:npm/%40vue/sfc-playground@0.0.0', 'pkg:npm/%40vue/template-explorer@0.0.0', 'pkg:npm/vite-debug']);
  assert.equal(graph.packages.filter(pkg => pkg.direct === true).length, 78);
  assert.equal(graph.packages.filter(pkg => pkg.id.includes('?')).length, 2);
  assert.deepEqual(histogram(graph), { '': 50, dev: 503, 'dev+optional': 142, devOptional: 1 });
  assert.deepEqual(rows(graph).filter(([id]) => ['pkg:npm/vue@3.5.35', 'pkg:npm/fsevents@2.3.3', 'pkg:npm/typescript@5.6.3']
    .includes(id as string)), [
    ['pkg:npm/vue@3.5.35', '3.5.35', 'path', true, [], 412, 431],
    ['pkg:npm/fsevents@2.3.3', '2.3.3', 'registry', false, ['dev', 'optional'], 5000, 5001],
    ['pkg:npm/typescript@5.6.3', '5.6.3', 'registry', true, [], 6122, 6122],
  ]);
  assert.deepEqual(targets(graph, 'pkg:npm/vue@3.5.35'), ['pkg:npm/%40vue/compiler-dom@3.5.35', 'pkg:npm/%40vue/compiler-sfc@3.5.35',
    'pkg:npm/%40vue/runtime-dom@3.5.35', 'pkg:npm/%40vue/server-renderer@3.5.35', 'pkg:npm/%40vue/shared@3.5.35',
    'pkg:npm/typescript@5.6.3']);
  assert.deepEqual(graph.losses, ['licenses']);
});

function histogram(graph: LockGraph): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { groups } of graph.packages) counts[groups.join('+')] = (counts[groups.join('+')] ?? 0) + 1;
  return counts;
}

test('pnpm reads the YAML pnpm writes: comments, quoting, explicit keys, block scalars and CRLF', () => {
  const simple = resource('v9/simple.yaml');
  const expected = lock(simple);
  assert.deepEqual(lock(simple.replaceAll('\n', '\r\n')), expected);
  const styled = [
    '# a comment before the document',
    'lockfileVersion: "9.0"   # the version',
    'importers:',
    '  .:',
    '    dependencies:',
    '      lodash: {specifier: "4.17.21", version: \'4.17.21\'}',
    '      ms:',
    '        specifier: 2.1.3',
    '        version: "2.1.3"',
    'packages:',
    '  ? lodash@4.17.21',
    `  : resolution: {integrity: ${expected.packages[1]!.integrity}}`,
    '    deprecated: >-',
    '      folded',
    '      text',
    '  ms@2.1.3:',
    '    resolution:',
    `      integrity: '${expected.packages[2]!.integrity}'`,
    '    cpu:',
    '    - x64',
    '    - arm64',
    '    os: [',
    '      darwin, linux',
    '    ]',
    'snapshots:',
    '  "lodash@4.17.21": {}',
    '  \'ms@2.1.3\': {}',
    '...',
  ].join('\n');
  const graph = lock(styled);
  assert.deepEqual(graph.packages.map(({ id, integrity, direct }) => [id, integrity, direct]),
    expected.packages.map(({ id, integrity, direct }) => [id, integrity, direct]));
  assert.deepEqual(graph.edges, expected.edges);
});

test('pnpm without importers leaves directness and groups unknown', () => {
  const graph = lock([
    'lockfileVersion: \'9.0\'',
    'packages:',
    `  ms@2.1.3: {resolution: {integrity: ${sha}}}`,
    '  local@file:packages/local:',
    '    resolution: {directory: packages/local, type: directory}',
    'snapshots: {}',
  ].join('\n'));
  assert.deepEqual(rows(graph), [
    ['pkg:npm/ms@2.1.3', '2.1.3', 'registry', 'unknown', [], 3, 3],
    ['pkg:npm/local', undefined, 'path', 'unknown', [], 4, 5],
  ]);
  assert.deepEqual(graph.roots, []);
  assert.deepEqual(graph.losses, ['roots', 'direct', 'groups', 'licenses']);
});

test('pnpm keeps keys from the file away from object prototypes', () => {
  const graph = lock([
    'lockfileVersion: \'9.0\'',
    'importers:',
    '  __proto__:',
    '    dependencies:',
    '      constructor: {specifier: 1.0.0, version: 1.0.0}',
    'packages:',
    `  constructor@1.0.0: {resolution: {integrity: ${sha}}}`,
    'snapshots:',
    '  constructor@1.0.0:',
    '    dependencies:',
    '      __proto__: link:__proto__',
  ].join('\n'));
  assert.deepEqual(graph.roots, ['pkg:npm/__proto__']);
  assert.deepEqual(graph.edges, [{ from: 'pkg:npm/__proto__', to: 'pkg:npm/constructor@1.0.0' },
    { from: 'pkg:npm/constructor@1.0.0', to: 'pkg:npm/__proto__' }]);
  assert.equal(({} as Record<string, unknown>).dependencies, undefined);
});

test('pnpm returns errors for unsupported, malformed, hostile and truncated input', () => {
  const simple = resource('v9/simple.yaml');
  const nested = 'lockfileVersion: \'9.0\'\nimporters:\n' + Array.from({ length: 200 }, (_, depth) => ' '.repeat(depth + 2) + 'a:').join('\n');
  const cases = [
    ['', 'Empty pnpm lockfile'], ['# only a comment', 'Empty pnpm lockfile'], ['- a', 'A pnpm lockfile must be a YAML mapping'],
    ['lockfileVersion: 3', 'Unsupported pnpm lockfile version'], ['lockfileVersion: \'10.0\'', 'Unsupported pnpm lockfile version'],
    ['importers: {}', 'Unsupported pnpm lockfile version'],
    [simple.replace('\'9.0\'', '&anchor \'9.0\''), 'Unsupported YAML node property'],
    [simple.replace('lodash@4.17.21: {}', 'lodash@4.17.21: *alias'), 'Unsupported YAML node property'],
    [simple.replace('  .:', '\t.:'), 'YAML indentation must not use tabs'],
    [simple.replace('ms@2.1.3: {}', 'lodash@4.17.21: {}'), 'Duplicate YAML mapping key'],
    [simple.replace('importers:', 'importers: [a]'), 'Unexpected YAML indentation'],
    [simple.replace('version: 4.17.21', 'version: [4.17.21]'), 'Invalid pnpm importer dependency'],
    [simple.replace('snapshots:', 'other:'), 'A pnpm 9 lockfile without snapshots'],
    [simple.replace('version: 4.17.21', 'version: "4.17.21\\q"'), 'Invalid YAML escape'],
    [simple.slice(0, simple.indexOf('==}') + 2), 'Unterminated YAML flow node'],
    [simple.slice(0, -8), 'Expected a YAML mapping entry'],
    ['lockfileVersion: \'9.0\'\nimporters: ' + '['.repeat(100_000), 'Unterminated YAML flow node'],
    ['lockfileVersion: \'9.0\'\nimporters: ' + '['.repeat(100) + ']'.repeat(100), 'YAML nesting is too deep'],
    [nested, 'YAML nesting is too deep'],
    ['lockfileVersion: \'9.0\'\nimporters:\n  .:\n    dependencies:\n      a: {version: 1.0.0}\n     b: 1', 'Unexpected YAML indentation'],
    ['lockfileVersion: \'9.0\'\nimporters: [a]', 'Invalid pnpm importers'],
    ['lockfileVersion: \'9.0\'\npackages:\n  noname: {}\nsnapshots: {}', 'A pnpm package has no name'],
    ['\u0000\u0001garbage: [}', 'Malformed YAML flow sequence'],
  ] as const;
  for (const [text, message] of cases) {
    assert.deepEqual(parse({ path: 'pnpm-lock.yaml', text }), { error: { code: 'invalid-input', message } }, text.slice(0, 80));
  }
  for (const version of generations) {
    const text = resource(version + '/peers-multi.yaml');
    for (let cut = 0; cut < text.length; cut += 97) assert.doesNotThrow(() => parse({ path: 'pnpm-lock.yaml', text: text.slice(0, cut) }));
  }
});

test('pnpm decodes the escapes of double-quoted values and folds line breaks inside quoted flow values', () => {
  const simple = resource('v9/simple.yaml');
  const integrityOf = (resolution: string) => pick(lock(simple.replace(/resolution: \{integrity: sha512-v2k[^}]*\}/, resolution)),
    'pkg:npm/lodash@4.17.21').integrity;
  for (const [resolution, expected] of [
    ['{integrity: "sha512-\\x41\\u0042\\U00000043\\/\\"\\\\\\t."}', 'sha512-ABC/"\\\t.'], ['{integrity: "\\U0010FFFF"}', '\u{10ffff}'],
    ['{integrity: "\\N\\_\\L\\P\\0\\e"}', '\x85\xa0  \0\x1b'], ["{integrity: 'it''s'}", "it's"],
    ['{integrity: "ab\n      cd"}', 'ab cd'], ["{integrity: 'ab\n      cd'}", 'ab cd'],
    ['{integrity: "ab  \n\n      cd"}', 'ab\ncd'], ['{integrity: "ab\n\n\n      cd"}', 'ab\n\ncd'],
    // An escaped line break joins the lines: white space before it stays, the next line's leading white space goes.
    ['{integrity: "ab \\\n      cd"}', 'ab cd'], ['{integrity: "ab\\\n\n      \\ cd"}', 'ab\n cd'],
    ['\n      integrity: "ab\\\n        cd"', 'abcd'],
  ] as const) assert.equal(integrityOf('resolution: ' + resolution), expected, resolution);
});

test('pnpm rejects a double-quoted escape that is short, not hexadecimal or beyond Unicode', () => {
  const simple = resource('v9/simple.yaml');
  for (const escape of ['\\xZZ', '\\x4', '\\u12', '\\U00110000']) {
    const text = simple.replace(/resolution: \{integrity: sha512-v2k[^}]*\}/, `resolution: {integrity: "${escape}"}`);
    assert.deepEqual(parse({ path: 'pnpm-lock.yaml', text }), { error: { code: 'invalid-input', message: 'Invalid YAML escape' } }, escape);
  }
});

test('pnpm resolves a link into a directory below a workspace member, and marks links to no member as unresolved edges', () => {
  const lockfile = (...links: string[]) => ['lockfileVersion: \'9.0\'', 'importers:', '  .:', '    dependencies:',
    ...links.flatMap((link, index) => ['      d' + index + ':', '        specifier: workspace:*', '        version: link:' + link]),
    '  packages/lib:', '    dependencies: {}', 'packages: {}', 'snapshots: {}', ''].join('\n');
  const read = (...links: string[]) => {
    const graph = parse({ path: 'pnpm-lock.yaml', text: lockfile(...links), manifests: {} });
    assert.ok(!('error' in graph));
    return graph;
  };
  const below = read('packages/lib/dist');
  assert.deepEqual(below.edges, [{ from: 'pkg:npm/.', to: 'pkg:npm/packages%2Flib' }]);
  assert.ok(!below.losses.includes('edges'));
  for (const outside of ['packages/other', '../outside', 'packages']) {
    const graph = read(outside);
    assert.deepEqual(graph.edges, [], outside);
    assert.ok(graph.losses.includes('edges'), outside);
  }
});
