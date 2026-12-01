import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { detect, formats, parse } from '../../main/ts/index.js';
import type { LockGraph, LockInput, LockPackage } from '../../main/ts/index.js';

const resources = new URL('../../../../src/test/fixtures/yarn/', import.meta.url);

// Fixtures named like a real lockfile or manifest carry a .txt suffix, so no tool mistakes them for this repository's own.
const disguised = /(?:^|\/)(?:yarn\.lock|package\.json)$/;

function resource(path: string): string {
  return readFileSync(new URL(disguised.test(path) ? path + '.txt' : path, resources), 'utf8');
}

/** Read every package.json below a resource folder, keyed by its path relative to that folder. */
function manifestsIn(folder: string): Record<string, string> {
  const manifests: Record<string, string> = {};
  const walk = (relative: string) => {
    for (const name of readdirSync(new URL(folder + relative, resources))) {
      const path = relative + name;
      if (statSync(new URL(folder + path, resources)).isDirectory()) walk(path + '/');
      else if (name === 'package.json.txt') manifests[path.slice(0, -4)] = resource(folder + path.slice(0, -4));
    }
  };
  walk('');
  return manifests;
}

function read(text: string, manifests?: LockInput['manifests'], path = 'yarn.lock'): LockGraph {
  const graph = parse({ path, text, ...(manifests === undefined ? {} : { manifests }) });
  if ('error' in graph) assert.fail(graph.error.message);
  return graph;
}

function find(graph: LockGraph, id: string): LockPackage {
  const row = graph.packages.find(pkg => pkg.id === id);
  if (row === undefined) assert.fail('Missing ' + id);
  return row;
}

function rows(graph: LockGraph) {
  return graph.packages.map(({ id, version, source, direct, groups, line, endLine }) => [id, version, source, direct, groups, line, endLine]);
}

function groupCounts(graph: LockGraph): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { groups } of graph.packages) {
    const key = groups.join('+') || 'prod';
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

const berryVersions = ['v4', 'v5', 'v6', 'v7', 'v8', 'v9'];
const sha512 = /^sha512:[0-9a-f]{128}$/;

test('yarn registers one npm format for classic and Berry lockfiles', () => {
  assert.equal(detect('yarn.lock', ''), 'yarn');
  assert.equal(detect('apps/web/yarn.lock', ''), 'yarn');
  assert.deepEqual(formats.find(format => format.id === 'yarn'),
    { id: 'yarn', ecosystem: 'npm', files: ['yarn.lock'], edges: true, direct: true, licenses: false, integrity: true });
});

test('yarn Berry reads the same small graph from every lockfile version', () => {
  const v9 = resource('cases/simple/yarn-berry-v9.lock');
  const texts = [...berryVersions.map(version => resource(`cases/simple/yarn-berry-${version}.lock`)),
    v9.replace('  version: 9', '  version: 10')];
  for (const text of texts) {
    const graph = read(text);
    assert.deepEqual(rows(graph), [
      ['pkg:npm/case-simple@0.0.0-use.local', '0.0.0-use.local', 'path', false, [], 8, 15],
      ['pkg:npm/lodash@4.17.21', '4.17.21', 'registry', true, [], 17, 22],
      ['pkg:npm/ms@2.1.3', '2.1.3', 'registry', true, [], 24, 29],
    ]);
    assert.deepEqual(graph.edges, [
      { from: 'pkg:npm/case-simple@0.0.0-use.local', to: 'pkg:npm/lodash@4.17.21' },
      { from: 'pkg:npm/case-simple@0.0.0-use.local', to: 'pkg:npm/ms@2.1.3' },
    ]);
    assert.deepEqual(graph.roots, ['pkg:npm/case-simple@0.0.0-use.local']);
    assert.deepEqual(graph.losses, ['groups', 'licenses']);
    assert.equal(find(graph, 'pkg:npm/case-simple@0.0.0-use.local').integrity, undefined);
    assert.match(find(graph, 'pkg:npm/ms@2.1.3').integrity!, sha512);
  }
  assert.equal(find(read(texts[4]!), 'pkg:npm/lodash@4.17.21').integrity, 'sha512:d8cbea072bb08655bb4c989da418994b073a608'
    + 'dffa608b09ac04b43a791b12aeae7cd7ad919aa4c925f33b48490b5cfe6c1f71d827956071dae2e7bb3a6b74c');

  const manifests = { 'package.json': JSON.stringify({ name: 'case-simple', dependencies: { lodash: '4.17.21' },
    devDependencies: { ms: '2.1.3' } }) };
  for (const text of texts) {
    const graph = read(text, manifests);
    assert.deepEqual(graph.packages.map(({ groups }) => groups), [[], [], ['dev']]);
    assert.deepEqual(graph.losses, ['licenses']);
  }
});

test('yarn Berry makes every workspace a root and follows workspace references', () => {
  for (const version of berryVersions) {
    const graph = read(resource(`cases/workspaces-basic/yarn-berry-${version}.lock`));
    assert.deepEqual(rows(graph), [
      ['pkg:npm/%40case-ws/a@0.0.0-use.local', '0.0.0-use.local', 'path', false, [], 8, 14],
      ['pkg:npm/%40case-ws/b@0.0.0-use.local', '0.0.0-use.local', 'path', false, [], 16, 22],
      ['pkg:npm/case-workspaces-basic@0.0.0-use.local', '0.0.0-use.local', 'path', false, [], 24, 28],
      ['pkg:npm/ms@2.1.3', '2.1.3', 'registry', true, [], 30, 35],
    ]);
    assert.deepEqual(graph.roots, ['pkg:npm/%40case-ws/a@0.0.0-use.local', 'pkg:npm/%40case-ws/b@0.0.0-use.local',
      'pkg:npm/case-workspaces-basic@0.0.0-use.local']);
    assert.equal(graph.edges.length, 2);
    assert.deepEqual(graph.losses, ['groups', 'licenses']);
  }
  const manifests = {
    'package.json': JSON.stringify({ name: 'case-workspace-cross-refs', workspaces: ['packages/*'] }),
    'packages/app/package.json': JSON.stringify({ name: '@case-ws/app', dependencies: { '@case-ws/core': 'workspace:*' },
      devDependencies: { '@case-ws/util': 'workspace:1.0.0' } }),
    'packages/core/package.json': JSON.stringify({ name: '@case-ws/core', devDependencies: { ms: '2.1.3' } }),
    'packages/util/package.json': JSON.stringify({ name: '@case-ws/util', dependencies: { '@case-ws/core': 'workspace:^',
      'is-buffer': '2.0.5' } }),
  };
  for (const version of berryVersions.slice(1)) {
    const text = resource(`cases/workspace-cross-refs/yarn-berry-${version}.lock`);
    const graph = read(text, manifests);
    assert.deepEqual(rows(graph), [
      ['pkg:npm/%40case-ws/app@0.0.0-use.local', '0.0.0-use.local', 'path', false, [], 8, 15],
      ['pkg:npm/%40case-ws/core@0.0.0-use.local', '0.0.0-use.local', 'path', true, [], 17, 23],
      ['pkg:npm/%40case-ws/util@0.0.0-use.local', '0.0.0-use.local', 'path', true, [], 25, 32],
      ['pkg:npm/case-workspace-cross-refs@0.0.0-use.local', '0.0.0-use.local', 'path', false, [], 34, 38],
      ['pkg:npm/is-buffer@2.0.5', '2.0.5', 'registry', true, [], 40, 45],
      ['pkg:npm/ms@2.1.3', '2.1.3', 'registry', true, ['dev'], 47, 52],
    ]);
    assert.deepEqual(graph.edges, [
      { from: 'pkg:npm/%40case-ws/app@0.0.0-use.local', to: 'pkg:npm/%40case-ws/core@0.0.0-use.local' },
      { from: 'pkg:npm/%40case-ws/app@0.0.0-use.local', to: 'pkg:npm/%40case-ws/util@0.0.0-use.local' },
      { from: 'pkg:npm/%40case-ws/core@0.0.0-use.local', to: 'pkg:npm/ms@2.1.3' },
      { from: 'pkg:npm/%40case-ws/util@0.0.0-use.local', to: 'pkg:npm/%40case-ws/core@0.0.0-use.local' },
      { from: 'pkg:npm/%40case-ws/util@0.0.0-use.local', to: 'pkg:npm/is-buffer@2.0.5' },
    ]);
    assert.equal(graph.roots.length, 4);
    assert.deepEqual(graph.losses, ['licenses']);
    assert.deepEqual(read(text).losses, ['groups', 'licenses']);
  }
});

test('yarn reads CRLF lockfiles with the same lines', () => {
  for (const file of [...berryVersions.map(version => `yarn-berry-${version}`), 'yarn-classic']) {
    const text = resource(`cases/yarn-crlf/${file}.lock`);
    const lf = read(text.replace(/\r\n/g, '\n'));
    const crlf = read(text.replace(/\r?\n/g, '\r\n'));
    assert.deepEqual(crlf, lf);
    assert.equal(lf.packages.length, file === 'yarn-classic' ? 2 : 3);
    assert.deepEqual(lf.packages.at(-1)!.id, 'pkg:npm/ms@2.1.3');
  }
  const classic = read(resource('cases/yarn-crlf/yarn-classic.lock').replace(/\r?\n/g, '\r\n'));
  assert.deepEqual(rows(classic), [
    ['pkg:npm/is-buffer@2.0.5', '2.0.5', 'registry', 'unknown', [], 5, 8],
    ['pkg:npm/ms@2.1.3', '2.1.3', 'registry', 'unknown', [], 10, 13],
  ]);
});

const hex = (digit: string) => digit.repeat(128);
const berry = [
  '# This file is generated by running "yarn install" inside your project.',
  '# Manual changes might be lost - proceed with caution!',
  '',
  '__metadata:',
  '  version: 8',
  '  cacheKey: 10c0',
  '',
  '"app@workspace:.":',
  '  version: 0.0.0-use.local',
  '  resolution: "app@workspace:."',
  '  dependencies:',
  '    fsevents: "npm:^2.3.2"',
  '    gen: "exec:./gen.js"',
  '    local-lib: "link:./libs/local"',
  '    ms-tarball: "https://example.com/ms-2.1.3.tgz"',
  '    portal-lib: "portal:./libs/portal"',
  '    react-dom: "virtual:abc123#npm:18.2.0"',
  '    string-width-cjs: "npm:string-width@^4.2.0"',
  '    tool: "workspace:^"',
  '    typescript: "npm:5.4.5"',
  '    widget: "git+https://example.com/widget.git#v1"',
  '  dependenciesMeta:',
  '    fsevents:',
  '      optional: true',
  '  languageName: unknown',
  '  linkType: soft',
  '',
  '"fsevents@npm:^2.3.2":',
  '  version: 2.3.3',
  '  resolution: "fsevents@npm:2.3.3"',
  '  checksum: 10c0/' + hex('a'),
  '  conditions: os=darwin',
  '  languageName: node',
  '  linkType: hard',
  '',
  '"fsevents@patch:fsevents@npm%3A^2.3.2#optional!builtin<compat/fsevents>":',
  '  version: 2.3.3',
  '  resolution: "fsevents@patch:fsevents@npm%3A2.3.3#optional!builtin<compat/fsevents>::version=2.3.3&hash=df0bf1"',
  '  conditions: os=darwin',
  '  languageName: node',
  '  linkType: hard',
  '',
  '"gen@exec:./gen.js::locator=app%40workspace%3A.":',
  '  version: 1.0.0',
  '  resolution: "gen@exec:./gen.js::locator=app%40workspace%3A."',
  '  languageName: node',
  '  linkType: hard',
  '',
  '"local-lib@link:./libs/local::locator=app%40workspace%3A.":',
  '  version: 0.0.0-use.local',
  '  resolution: "local-lib@link:./libs/local::locator=app%40workspace%3A."',
  '  languageName: node',
  '  linkType: soft',
  '',
  '"ms-tarball@https://example.com/ms-2.1.3.tgz":',
  '  version: 2.1.3',
  '  resolution: "ms-tarball@https://example.com/ms-2.1.3.tgz"',
  '  checksum: 10c0/' + hex('b'),
  '  languageName: node',
  '  linkType: hard',
  '',
  '"ms@npm:2.1.3":',
  '  version: 2.1.3',
  '  resolution: "ms@npm:2.1.3"',
  '  checksum: 10c0/' + hex('c'),
  '  languageName: node',
  '  linkType: hard',
  '',
  '"portal-lib@portal:./libs/portal::locator=app%40workspace%3A.":',
  '  version: 0.0.0-use.local',
  '  resolution: "portal-lib@portal:./libs/portal::locator=app%40workspace%3A."',
  '  dependencies:',
  '    ms: "npm:2.1.3"',
  '  languageName: node',
  '  linkType: soft',
  '',
  '"react-dom@npm:18.2.0":',
  '  version: 18.2.0',
  '  resolution: "react-dom@npm:18.2.0"',
  '  peerDependencies:',
  '    react: ^18.2.0',
  '  languageName: node',
  '  linkType: hard',
  '',
  '"react-dom@virtual:abc123#npm:18.2.0":',
  '  version: 18.2.0',
  '  resolution: "react-dom@virtual:abc123#npm:18.2.0"',
  '  dependencies:',
  '    react: "npm:18.2.0"',
  '  peerDependencies:',
  '    react: ^18.2.0',
  '  languageName: node',
  '  linkType: hard',
  '',
  '"react@npm:18.2.0":',
  '  version: 18.2.0',
  '  resolution: "react@npm:18.2.0"',
  '  languageName: node',
  '  linkType: hard',
  '',
  '"string-width-cjs@npm:string-width@^4.2.0, string-width@npm:^4.1.0":',
  '  version: 4.2.3',
  '  resolution: "string-width@npm:4.2.3"',
  '  languageName: node',
  '  linkType: hard',
  '',
  '"tool@workspace:^, tool@workspace:packages/tool":',
  '  version: 0.0.0-use.local',
  '  resolution: "tool@workspace:packages/tool"',
  '  dependencies:',
  '    ms: "npm:2.1.3"',
  '    string-width: "npm:^4.1.0"',
  '  languageName: unknown',
  '  linkType: soft',
  '',
  '"typescript@npm:5.4.5":',
  '  version: 5.4.5',
  '  resolution: "typescript@npm:5.4.5"',
  '  languageName: node',
  '  linkType: hard',
  '',
  '? "typescript@patch:typescript@npm%3A5.4.5#optional!builtin<compat/typescript>"',
  ':',
  '  version: 5.4.5',
  '  resolution: "typescript@patch:typescript@npm%3A5.4.5#optional!builtin<compat/typescript>::version=5.4.5&hash=5adc0c"',
  '  languageName: node',
  '  linkType: hard',
  '',
  '"widget@git+https://example.com/widget.git#v1":',
  '  version: 1.0.0',
  '  resolution: "widget@https://example.com/widget.git#commit=0123456789abcdef0123456789abcdef01234567"',
  '  languageName: node',
  '  linkType: hard',
  '',
].join('\n');

const berryManifests = {
  'package.json': JSON.stringify({ name: 'app', dependencies: { gen: 'exec:./gen.js', 'local-lib': 'link:./libs/local',
    'portal-lib': 'portal:./libs/portal', 'react-dom': '18.2.0', 'string-width-cjs': 'npm:string-width@^4.2.0',
    typescript: '5.4.5', widget: 'git+https://example.com/widget.git#v1' },
  devDependencies: { 'ms-tarball': 'https://example.com/ms-2.1.3.tgz', tool: 'workspace:^' },
  optionalDependencies: { fsevents: '^2.3.2' } }),
  'packages/tool/package.json': JSON.stringify({ name: 'tool', dependencies: { 'string-width': '^4.1.0' },
    devDependencies: { ms: '2.1.3' } }),
};

test('yarn Berry keeps patched, virtual, aliased, git, tarball and local packages apart', () => {
  const app = 'pkg:npm/app@0.0.0-use.local';
  const local = '?locator=app%40workspace%3A.&path=.%2Flibs%2F';
  const widget = 'pkg:npm/widget@1.0.0?vcs_url=https%3A%2F%2Fexample.com%2Fwidget.git%23commit%3D0123456789abcdef0123456789abcdef01234567';
  const graph = read(berry, berryManifests);
  assert.deepEqual(graph.packages.map(({ id, source, direct, groups, line, endLine }) => [id, source, direct, groups, line, endLine]), [
    [app, 'path', false, [], 8, 26],
    ['pkg:npm/fsevents@2.3.3', 'registry', false, ['optional'], 28, 34],
    ['pkg:npm/fsevents@2.3.3?patch=df0bf1', 'registry', true, ['optional'], 36, 41],
    ['pkg:npm/gen@1.0.0?locator=app%40workspace%3A.&resolution=exec%3A.%2Fgen.js', 'unknown', true, [], 43, 47],
    ['pkg:npm/local-lib@0.0.0-use.local' + local + 'local', 'path', true, [], 49, 53],
    ['pkg:npm/ms-tarball@2.1.3?download_url=https%3A%2F%2Fexample.com%2Fms-2.1.3.tgz', 'url', true, ['dev'], 55, 60],
    ['pkg:npm/ms@2.1.3', 'registry', true, [], 62, 67],
    ['pkg:npm/portal-lib@0.0.0-use.local' + local + 'portal', 'path', true, [], 69, 75],
    ['pkg:npm/react-dom@18.2.0', 'registry', false, [], 77, 83],
    ['pkg:npm/react-dom@18.2.0?virtual=abc123', 'registry', true, [], 85, 93],
    ['pkg:npm/react@18.2.0', 'registry', false, [], 95, 99],
    ['pkg:npm/string-width@4.2.3', 'registry', true, [], 101, 105],
    ['pkg:npm/tool@0.0.0-use.local', 'path', true, [], 107, 114],
    ['pkg:npm/typescript@5.4.5', 'registry', false, [], 116, 120],
    ['pkg:npm/typescript@5.4.5?patch=5adc0c', 'registry', true, [], 122, 127],
    [widget, 'git', true, [], 129, 133],
  ]);
  assert.deepEqual(graph.edges, [
    { from: app, to: 'pkg:npm/fsevents@2.3.3?patch=df0bf1' },
    { from: app, to: 'pkg:npm/gen@1.0.0?locator=app%40workspace%3A.&resolution=exec%3A.%2Fgen.js' },
    { from: app, to: 'pkg:npm/local-lib@0.0.0-use.local' + local + 'local' },
    { from: app, to: 'pkg:npm/ms-tarball@2.1.3?download_url=https%3A%2F%2Fexample.com%2Fms-2.1.3.tgz' },
    { from: app, to: 'pkg:npm/portal-lib@0.0.0-use.local' + local + 'portal' },
    { from: app, to: 'pkg:npm/react-dom@18.2.0?virtual=abc123' },
    { from: app, to: 'pkg:npm/string-width@4.2.3' },
    { from: app, to: 'pkg:npm/tool@0.0.0-use.local' },
    { from: app, to: 'pkg:npm/typescript@5.4.5?patch=5adc0c' },
    { from: app, to: widget },
    { from: 'pkg:npm/fsevents@2.3.3?patch=df0bf1', to: 'pkg:npm/fsevents@2.3.3' },
    { from: 'pkg:npm/portal-lib@0.0.0-use.local' + local + 'portal', to: 'pkg:npm/ms@2.1.3' },
    { from: 'pkg:npm/react-dom@18.2.0?virtual=abc123', to: 'pkg:npm/react-dom@18.2.0' },
    { from: 'pkg:npm/react-dom@18.2.0?virtual=abc123', to: 'pkg:npm/react@18.2.0' },
    { from: 'pkg:npm/tool@0.0.0-use.local', to: 'pkg:npm/ms@2.1.3' },
    { from: 'pkg:npm/tool@0.0.0-use.local', to: 'pkg:npm/string-width@4.2.3' },
    { from: 'pkg:npm/typescript@5.4.5?patch=5adc0c', to: 'pkg:npm/typescript@5.4.5' },
  ]);
  assert.deepEqual(graph.roots, [app, 'pkg:npm/tool@0.0.0-use.local']);
  assert.deepEqual(graph.losses, ['licenses']);
  assert.equal(find(graph, 'pkg:npm/fsevents@2.3.3').integrity, 'sha512:' + hex('a'));
  assert.equal(find(graph, 'pkg:npm/fsevents@2.3.3?patch=df0bf1').integrity, undefined);
  assert.equal(find(graph, 'pkg:npm/string-width@4.2.3').name, 'string-width');

  const bare = read(berry);
  assert.deepEqual(bare.packages.map(({ groups }) => groups.length), bare.packages.map(() => 0));
  assert.deepEqual(bare.edges, graph.edges);
  assert.deepEqual(bare.losses, ['groups', 'licenses']);
  assert.deepEqual(read(berry, { 'package.json': berryManifests['package.json'] }).losses, ['groups', 'licenses']);
});

test('yarn Berry binds a patched descriptor and a patch scoped to its consumer', () => {
  const graph = read(resource('cases/patch-yarn/yarn-berry-v9.lock'));
  const patched = 'pkg:npm/lodash@4.17.21?locator=case-patch-yarn%40workspace%3A.&patch=858da5';
  assert.deepEqual(rows(graph), [
    ['pkg:npm/case-patch-yarn@0.0.0-use.local', '0.0.0-use.local', 'path', false, [], 8, 14],
    ['pkg:npm/lodash@4.17.21', '4.17.21', 'registry', false, [], 16, 21],
    [patched, '4.17.21', 'registry', true, [], 23, 28],
  ]);
  assert.deepEqual(graph.edges, [
    { from: 'pkg:npm/case-patch-yarn@0.0.0-use.local', to: patched },
    { from: patched, to: 'pkg:npm/lodash@4.17.21' },
  ]);
  const explicit = resource('cases/patch-yarn/yarn-berry-v9.lock').replace('lodash: "npm:4.17.21"',
    'lodash: "patch:lodash@npm%3A4.17.21#./.yarn/patches/lodash-npm-4.17.21-6382451519.patch"');
  assert.deepEqual(read(explicit).edges, graph.edges);
});

test('yarn Berry reads git, GitHub and tarball dependencies of every version', () => {
  for (const version of ['v4', 'v5', 'v6', 'v7', 'v8']) {
    const graph = read(resource(`cases/vcs-tarball/yarn-berry-${version}.lock`));
    assert.deepEqual(graph.packages.map(({ name, version: locked, source }) => [name, locked, source]), [
      ['case-git-github-tarball', '0.0.0-use.local', 'path'], ['is-git', '6.3.1', 'git'], ['is-github', '6.3.1', 'git'],
      ['ms-tarball', '2.1.3', 'url'],
    ]);
    assert.match(graph.packages[1]!.id, /^pkg:npm\/is-git@6\.3\.1\?vcs_url=.+%23commit%3D[0-9a-f]{40}$/);
    assert.equal(graph.packages[3]!.id, 'pkg:npm/ms-tarball@2.1.3?download_url=https%3A%2F%2Fregistry.npmjs.org%2Fms%2F-%2Fms-2.1.3.tgz');
    assert.equal(graph.edges.length, 3);
    assert.ok(graph.packages.slice(1).every(pkg => pkg.direct === true));
  }
});

test('yarn Berry applies root resolutions and binds only an unambiguous locked version', () => {
  const entry = (key: string, version: string, dependencies: readonly string[] = []) => [
    `"${key}":`, `  version: ${version}`, `  resolution: "${key.split(', ').at(-1)!.replace(/@npm:.*$/, '')}@npm:${version}"`,
    ...dependencies.length ? ['  dependencies:', ...dependencies.map(row => '    ' + row)] : [],
    '  languageName: node', '  linkType: hard', ''];
  const text = ['__metadata:', '  version: 8', '', '"root@workspace:.":', '  version: 0.0.0-use.local',
    '  resolution: "root@workspace:."', '  dependencies:', '    a: "npm:1.0.0"', '  languageName: unknown', '  linkType: soft', '',
    ...entry('a@npm:1.0.0', '1.0.0', ['b: "npm:^1.0.0"', 'c: "npm:^2.0.0"', 'd: "catalog:"', 'e: "catalog:"', 'f: "npm:latest"',
      'g: "npm:>=2.0.0-rc.0 <3"']),
    ...entry('b@npm:1.5.0', '1.5.0'), ...entry('c@npm:3.0.0', '3.0.0'), ...entry('c@npm:3.1.0', '3.1.0'),
    ...entry('d@npm:1.0.0', '1.0.0'), ...entry('e@npm:1.0.0', '1.0.0'), ...entry('e@npm:2.0.0', '2.0.0'),
    ...entry('f@npm:latest', '4.0.0'), ...entry('g@npm:2.0.0-rc.1', '2.0.0-rc.1'), ...entry('g@npm:1.0.0', '1.0.0')].join('\n');
  const targets = (graph: LockGraph) => graph.edges.filter(edge => edge.from === 'pkg:npm/a@1.0.0').map(edge => edge.to);
  const loose = read(text);
  assert.deepEqual(targets(loose), ['pkg:npm/b@1.5.0', 'pkg:npm/d@1.0.0', 'pkg:npm/f@4.0.0', 'pkg:npm/g@2.0.0-rc.1']);
  assert.deepEqual(loose.losses, ['edges', 'groups', 'licenses']);
  const manifests = { 'package.json': JSON.stringify({ name: 'root', dependencies: { a: '1.0.0' },
    resolutions: { '**/c': '3.1.0', 'a/e@catalog:': 'npm:2.0.0', '__proto__': '1.0.0' } }) };
  const pinned = read(text, manifests);
  assert.deepEqual(targets(pinned), ['pkg:npm/b@1.5.0', 'pkg:npm/c@3.1.0', 'pkg:npm/d@1.0.0', 'pkg:npm/e@2.0.0',
    'pkg:npm/f@4.0.0', 'pkg:npm/g@2.0.0-rc.1']);
  assert.deepEqual(pinned.losses, ['groups', 'licenses']);
  assert.deepEqual(find(pinned, 'pkg:npm/c@3.0.0').groups, []);
});

test('yarn Berry reads the qiwi/pijma lockfile (v8)', () => {
  const graph = read(resource('real/pijma/yarn.lock'));
  assert.equal(graph.packages.length, 305);
  assert.equal(graph.edges.length, 430);
  assert.deepEqual(graph.roots, ['core', 'desktop-extra', 'desktop', 'fonts', 'infra', 'mobile', 'ssr']
    .map(name => `pkg:npm/%40qiwi/pijma-${name}@0.0.0-use.local`).concat('pkg:npm/%40qiwi/pijma@0.0.0-use.local'));
  assert.equal(graph.packages.filter(pkg => pkg.direct === true).length, 23);
  assert.deepEqual(graph.losses, ['edges', 'groups', 'licenses']);
  assert.deepEqual(['@babel/code-frame', 'typescript', 'react-docgen-typescript', 'resolve'].flatMap(name =>
    graph.packages.filter(pkg => pkg.name === name)).map(({ id, version, direct, line, endLine }) => [id, version, direct, line, endLine]), [
    ['pkg:npm/%40babel/code-frame@7.26.2', '7.26.2', false, 8, 17],
    ['pkg:npm/typescript@4.9.5', '4.9.5', false, 2594, 2602],
    ['pkg:npm/typescript@4.9.5?patch=289587', '4.9.5', true, 2604, 2612],
    ['pkg:npm/react-docgen-typescript@2.2.2', '2.2.2', false, 2092, 2099],
    ['pkg:npm/react-docgen-typescript@2.2.2?patch=43dc89', '2.2.2', true, 2101, 2108],
    ['pkg:npm/resolve@1.22.10', '1.22.10', false, 2250, 2261],
    ['pkg:npm/resolve@1.22.10?patch=c3c19d', '1.22.10', false, 2263, 2274],
  ]);
  assert.equal(find(graph, 'pkg:npm/%40babel/code-frame@7.26.2').integrity, 'sha512:db2c2122af79d31ca916755331bb4bac96feb2b334cdaca5'
    + '097a6b467fdd41963b89b14b6836a14f083de7ff887fc78fa1b3c10b14e743d33e12dbfe5ee3d223');
  assert.ok(graph.edges.some(edge => edge.from === 'pkg:npm/%40qiwi/pijma-infra@0.0.0-use.local'
    && edge.to === 'pkg:npm/typescript@4.9.5?patch=289587'));
  assert.ok(graph.edges.some(edge => edge.from === 'pkg:npm/typescript@4.9.5?patch=289587' && edge.to === 'pkg:npm/typescript@4.9.5'));
  assert.ok(graph.packages.every(pkg => pkg.source === (pkg.version === '0.0.0-use.local' ? 'path' : 'registry')));
});

test('yarn Berry reads real lockfiles of versions 4, 6, 7, 9 and 10', () => {
  const jest = read(resource('real/jest26/yarn.lock'), manifestsIn('real/jest26/'));
  assert.equal(jest.packages.length, 147);
  assert.equal(jest.edges.length, 247);
  assert.deepEqual(jest.roots, ['@jest/fake-timers', '@jest/types', 'jest-message-util', 'jest-mock', 'jest-util']
    .map(name => 'pkg:npm/' + name.replace('@', '%40') + '@0.0.0-use.local'));
  assert.deepEqual(groupCounts(jest), { prod: 140, dev: 7 });
  assert.deepEqual(jest.losses, ['groups', 'licenses']);
  assert.deepEqual(rows(jest).slice(0, 2), [
    ['pkg:npm/%40babel/code-frame@7.10.4', '7.10.4', 'registry', true, [], 8, 15],
    ['pkg:npm/%40babel/helper-validator-identifier@7.10.4', '7.10.4', 'registry', false, [], 17, 22],
  ]);
  assert.deepEqual(find(jest, 'pkg:npm/%40types/graceful-fs@4.1.3').groups, ['dev']);
  assert.equal(find(jest, 'pkg:npm/%40jest/fake-timers@24.9.0').groups.length, 0);

  const mware = read(resource('real/mware/yarn.lock'));
  assert.equal(mware.packages.length, 70);
  assert.equal(mware.edges.length, 132);
  assert.equal(mware.roots.length, 10);
  assert.deepEqual(mware.losses, ['groups', 'licenses']);
  assert.deepEqual(rows(mware)[1], ['pkg:npm/%40qiwi/mware-core@0.0.0-use.local', '0.0.0-use.local', 'path', true, [], 18, 26]);
  assert.ok(mware.edges.some(edge => edge.from === 'pkg:npm/%40qiwi/mware-core@0.0.0-use.local'
    && edge.to === 'pkg:npm/%40qiwi/mware-infra@0.0.0-use.local'));

  const nest = read(resource('real/nestjs/yarn.lock'));
  assert.equal(nest.packages.length, 149);
  assert.equal(nest.edges.length, 208);
  assert.deepEqual(nest.roots, ['pkg:npm/%40qiwi/nestjs-enterprise-config@0.0.0-use.local']);
  assert.equal(nest.packages.filter(pkg => pkg.direct === true).length, 10);
  assert.deepEqual(nest.losses, ['groups', 'licenses']);
  assert.deepEqual(rows(nest)[0], ['pkg:npm/%40babel/code-frame@7.16.7', '7.16.7', 'registry', false, [], 8, 15]);

  const babel = read(resource('real/babel/yarn.lock'));
  assert.equal(babel.packages.length, 31);
  assert.equal(babel.edges.length, 61);
  assert.equal(babel.roots.length, 12);
  assert.deepEqual(babel.losses, ['edges', 'groups', 'licenses']);
  assert.deepEqual(rows(babel)[2], ['pkg:npm/%40babel/core@0.0.0-use.local', '0.0.0-use.local', 'path', true, [], 24, 42]);

  const prettier = read(resource('real/prettier/yarn.lock'), manifestsIn('real/prettier/'));
  assert.equal(prettier.packages.length, 57);
  assert.equal(prettier.edges.length, 59);
  assert.deepEqual(prettier.roots, ['pkg:npm/prettier@0.0.0-use.local']);
  assert.deepEqual(groupCounts(prettier), { 'dev+optional': 26, prod: 26, dev: 5 });
  assert.deepEqual(prettier.losses, ['licenses']);
  assert.deepEqual(['pkg:npm/%40esbuild/linux-x64@0.28.0', 'pkg:npm/esbuild@0.28.0', 'pkg:npm/prettier@3.8.3',
    'pkg:npm/typescript@6.0.3', 'pkg:npm/typescript@6.0.3?patch=5786d5', 'pkg:npm/fastq@1.20.1'].map(id => {
    const { direct, groups, line, endLine, integrity } = find(prettier, id);
    return [direct, groups, line, endLine, integrity === undefined];
  }), [
    [false, ['dev', 'optional'], 120, 125, true],
    [true, ['dev'], 226, 313, false],
    [true, ['dev'], 452, 459, false],
    [false, [], 529, 537, false],
    [true, [], 539, 547, false],
    [false, [], 328, 335, false],
  ]);
});

test('yarn classic takes roots, direct flags and groups from the manifests', () => {
  const text = resource('cases/workspaces-basic/yarn-classic.lock');
  const loose = read(text);
  assert.deepEqual(rows(loose), [['pkg:npm/ms@2.1.3', '2.1.3', 'registry', 'unknown', [], 5, 8]]);
  assert.deepEqual(loose.roots, []);
  assert.deepEqual(loose.losses, ['roots', 'direct', 'groups', 'licenses']);
  assert.equal(loose.packages[0]!.integrity, 'sha512:e85973b9b4cb646dc9d9afcd542025784863ceae68c601f268253dc985ef70bb2fa1568726afece715c8ebf5d73fab73ed1f7100eb479d23bfb57b45dd645394');

  const manifests = {
    'package.json': JSON.stringify({ name: 'case-workspaces-basic', private: true, workspaces: { packages: ['packages/*'] } }),
    'packages/a/package.json': JSON.stringify({ name: '@case-ws/a', version: '1.0.0', dependencies: { ms: '2.1.3' } }),
    'packages/b/package.json': JSON.stringify({ name: '@case-ws/b', version: '1.0.0', devDependencies: { ms: '2.1.3' } }),
    'other/package.json': JSON.stringify({ name: 'not-a-member', dependencies: { left: '1.0.0' } }),
  };
  const graph = read(text, manifests);
  assert.deepEqual(rows(graph), [['pkg:npm/ms@2.1.3', '2.1.3', 'registry', true, [], 5, 8]]);
  assert.deepEqual(graph.roots, ['pkg:npm/case-workspaces-basic', 'pkg:npm/%40case-ws/a@1.0.0', 'pkg:npm/%40case-ws/b@1.0.0']);
  assert.deepEqual(graph.edges, [
    { from: 'pkg:npm/%40case-ws/a@1.0.0', to: 'pkg:npm/ms@2.1.3' },
    { from: 'pkg:npm/%40case-ws/b@1.0.0', to: 'pkg:npm/ms@2.1.3' },
  ]);
  assert.deepEqual(graph.losses, ['licenses']);
  const nested = Object.fromEntries(Object.entries(manifests).map(([path, value]) => ['web/' + path, value]));
  assert.deepEqual(read(text, nested, 'web/yarn.lock').roots, graph.roots);
  assert.deepEqual(read(text, nested).losses, loose.losses);
});

const sri = (algorithm: string, byte: number, length: number) => algorithm + '-' + Buffer.alloc(length, byte).toString('base64');
const tarball = (name: string, host = 'https://registry.yarnpkg.com') => `${host}/${name}/-/${name}-1.0.0.tgz`;
const classic = [
  '# THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.',
  '# yarn lockfile v1',
  '',
  '',
  '"@scope/dev-only@^1.0.0":',
  '  version "1.0.0"',
  `  resolved "https://registry.yarnpkg.com/@scope/dev-only/-/dev-only-1.0.0.tgz#${'1'.repeat(40)}"`,
  `  integrity "${sri('sha1', 1, 20)} ${sri('sha512', 2, 64)}"`,
  '  dependencies:',
  '    both "^1.0.0"',
  '  optionalDependencies:',
  '    opt-of-dev "^1.0.0"',
  '',
  'both@^1.0.0:',
  '  version "1.0.0"',
  `  resolved "${tarball('both')}"`,
  '',
  'fork@1.0.0:',
  '  version "1.0.0"',
  `  resolved "${tarball('fork')}"`,
  '',
  'fork@^1.0.1:',
  '  version "1.0.0"',
  `  resolved "${tarball('fork', 'https://npm.example.com')}"`,
  '',
  'linked@link:./linked:',
  '  version "0.0.0"',
  '  uid ""',
  '',
  '"local-file@file:./vendor/local":',
  '  version "0.1.0"',
  '  resolved "file:./vendor/local"',
  '',
  'opt-of-dev@^1.0.0:',
  '  version "1.0.0"',
  `  resolved "${tarball('opt-of-dev')}"`,
  '',
  'optional-only@^2.0.0:',
  '  version "2.0.0"',
  `  resolved "${tarball('optional-only')}"`,
  '  dependencies:',
  '    both "^1.0.0"',
  '  optionalDependencies:',
  '    missing-platform "^1.0.0"',
  '',
  `stale@^0.1.0:`,
  '  version "0.1.0"',
  `  resolved "${tarball('stale')}#${'ab'.repeat(20)}"`,
  '',
  '"string-width-cjs@npm:string-width@^4.2.0", string-width@^4.1.0:',
  '  version "4.2.3"',
  `  resolved "https://registry.yarnpkg.com/string-width/-/string-width-4.2.3.tgz#${'2'.repeat(40)}"`,
  `  integrity ${sri('sha512', 3, 64)}`,
  '',
  'twin@1.0.0:',
  '  version "1.0.0"',
  `  resolved "${tarball('twin')}"`,
  '',
  'twin@^1.0.0:',
  '  version "1.0.0"',
  `  resolved "${tarball('twin')}"`,
  '',
].join('\n');

const classicManifests = {
  'package.json': JSON.stringify({ name: 'web', version: '1.0.0', workspaces: ['packages/*', '!packages/ignored'],
    dependencies: { 'string-width': '^4.1.0', 'local-file': 'file:./vendor/local', linked: 'link:./linked', twin: '1.0.0',
      fork: '1.0.0', 'member-b': '^1.0.0' },
    devDependencies: { '@scope/dev-only': '^1.0.0', 'string-width': '^4.1.0' },
    optionalDependencies: { 'optional-only': '^2.0.0' } }),
  'packages/b/package.json': JSON.stringify({ name: 'member-b', version: '1.0.0',
    dependencies: { 'string-width-cjs': 'npm:string-width@^4.2.0', fork: '^1.0.1', missing: '^9.0.0' } }),
  'packages/c/package.json': JSON.stringify({ version: '0.0.1', dependencies: { twin: '^1.0.0' } }),
  'packages/ignored/package.json': JSON.stringify({ name: 'ignored', dependencies: { stale: '^0.1.0' } }),
};

test('yarn classic reads aliases, local and forked sources, hashes and npm groups', () => {
  const graph = read(classic, classicManifests);
  const fork = (host: string) => 'pkg:npm/fork@1.0.0?download_url=' + encodeURIComponent(tarball('fork', host));
  assert.deepEqual(rows(graph), [
    ['pkg:npm/%40scope/dev-only@1.0.0', '1.0.0', 'registry', true, ['dev'], 5, 12],
    ['pkg:npm/both@1.0.0', '1.0.0', 'registry', false, ['devOptional'], 14, 16],
    [fork('https://registry.yarnpkg.com'), '1.0.0', 'registry', true, [], 18, 20],
    [fork('https://npm.example.com'), '1.0.0', 'registry', true, [], 22, 24],
    ['pkg:npm/linked@0.0.0?path=.%2Flinked', '0.0.0', 'path', true, [], 26, 28],
    ['pkg:npm/local-file@0.1.0?path=.%2Fvendor%2Flocal', '0.1.0', 'path', true, [], 30, 32],
    ['pkg:npm/opt-of-dev@1.0.0', '1.0.0', 'registry', false, ['dev', 'optional'], 34, 36],
    ['pkg:npm/optional-only@2.0.0', '2.0.0', 'registry', true, ['optional'], 38, 44],
    ['pkg:npm/stale@0.1.0', '0.1.0', 'registry', false, [], 46, 48],
    ['pkg:npm/string-width@4.2.3', '4.2.3', 'registry', true, [], 50, 53],
    ['pkg:npm/twin@1.0.0', '1.0.0', 'registry', true, [], 55, 57],
  ]);
  assert.deepEqual(graph.roots, ['pkg:npm/web@1.0.0', 'pkg:npm/member-b@1.0.0', 'pkg:npm/c@0.0.1']);
  assert.deepEqual(graph.edges.filter(edge => !edge.from.startsWith('pkg:npm/web')), [
    { from: 'pkg:npm/%40scope/dev-only@1.0.0', to: 'pkg:npm/both@1.0.0' },
    { from: 'pkg:npm/%40scope/dev-only@1.0.0', to: 'pkg:npm/opt-of-dev@1.0.0' },
    { from: 'pkg:npm/optional-only@2.0.0', to: 'pkg:npm/both@1.0.0' },
    { from: 'pkg:npm/member-b@1.0.0', to: 'pkg:npm/string-width@4.2.3' },
    { from: 'pkg:npm/member-b@1.0.0', to: fork('https://npm.example.com') },
    { from: 'pkg:npm/c@0.0.1', to: 'pkg:npm/twin@1.0.0' },
  ]);
  assert.ok(graph.edges.some(edge => edge.from === 'pkg:npm/web@1.0.0' && edge.to === 'pkg:npm/member-b@1.0.0'));
  assert.equal(graph.edges.filter(edge => edge.from === 'pkg:npm/web@1.0.0').length, 8);
  assert.deepEqual(graph.losses, ['edges', 'groups', 'licenses']);
  assert.equal(find(graph, 'pkg:npm/%40scope/dev-only@1.0.0').integrity, 'sha512:' + '02'.repeat(64));
  assert.equal(find(graph, 'pkg:npm/string-width@4.2.3').integrity, 'sha512:' + '03'.repeat(64));
  assert.equal(find(graph, 'pkg:npm/stale@0.1.0').integrity, 'sha1:' + 'ab'.repeat(20));
  assert.equal(find(graph, 'pkg:npm/both@1.0.0').integrity, undefined);

  const headerless = read(classic.split('\n').slice(4).join('\n'));
  assert.equal(headerless.packages.length, 11);
  assert.equal(headerless.packages[0]!.line, 1);
  assert.deepEqual(headerless.losses, ['roots', 'direct', 'groups', 'licenses']);
  assert.ok(headerless.packages.every(pkg => pkg.direct === 'unknown' && pkg.groups.length === 0));
  assert.equal(headerless.edges.length, 3);
});

test('yarn classic reads small cases and the lodash and webpack lockfiles', () => {
  const scopes = read(resource('cases/deps-with-scopes/yarn-classic.lock'));
  assert.deepEqual(scopes.packages.map(pkg => pkg.id), ['pkg:npm/%40sindresorhus/is@6.3.1', 'pkg:npm/%40types/node@20.11.30',
    'pkg:npm/ms@2.1.3', 'pkg:npm/undici-types@5.26.5']);
  assert.deepEqual(scopes.edges, [{ from: 'pkg:npm/%40types/node@20.11.30', to: 'pkg:npm/undici-types@5.26.5' }]);

  const vcs = read(resource('cases/vcs-tarball/yarn-classic.lock'));
  assert.deepEqual(vcs.packages.map(({ id, source, integrity }) => [id, source, integrity]), [
    ['pkg:npm/is-git@6.3.1?vcs_url=' + encodeURIComponent('git+https://github.com/sindresorhus/is.git#47f49741eacf0a3678684738159a87c2011bb026'),
      'git', undefined],
    ['pkg:npm/is-github@6.3.1?vcs_url='
      + encodeURIComponent('https://codeload.github.com/sindresorhus/is/tar.gz/47f49741eacf0a3678684738159a87c2011bb026'), 'git', undefined],
    ['pkg:npm/ms-tarball@2.1.3?download_url=' + encodeURIComponent('https://registry.npmjs.org/ms/-/ms-2.1.3.tgz'), 'url',
      'sha1:574c8138ce1d2b5861f0b44579dbadd60c6615b2'],
  ]);

  const peers = read(resource('cases/peers-basic/yarn-classic.lock'));
  assert.equal(peers.packages.length, 5);
  assert.equal(peers.edges.length, 5);

  const lodash = read(resource('real/lodash/yarn.lock'));
  assert.equal(lodash.packages.length, 170);
  assert.equal(lodash.edges.length, 221);
  assert.deepEqual(lodash.roots, []);
  assert.deepEqual(lodash.losses, ['roots', 'direct', 'groups', 'licenses']);
  assert.deepEqual(rows(lodash)[0], ['pkg:npm/abbrev@1.0.9', '1.0.9', 'registry', 'unknown', [], 3, 5]);
  assert.equal(lodash.packages[0]!.integrity, 'sha1:91b4792588a7738c25f35dd6f63752a2f8776135');
  assert.ok(lodash.packages.every(pkg => pkg.source === 'registry' && pkg.integrity?.startsWith('sha1:')));
  assert.ok(lodash.edges.some(edge => edge.from === 'pkg:npm/chokidar@1.6.1' && edge.to.startsWith('pkg:npm/fsevents@')));

  const webpack = read(resource('real/webpack/yarn.lock'), manifestsIn('real/webpack/'));
  assert.equal(webpack.packages.length, 66);
  assert.equal(webpack.edges.length, 104);
  assert.deepEqual(webpack.roots, ['pkg:npm/webpack@5.107.2']);
  assert.equal(webpack.packages.filter(pkg => pkg.direct === true).length, 16);
  assert.deepEqual(groupCounts(webpack), { dev: 42, prod: 12, 'dev+optional': 12 });
  assert.deepEqual(webpack.losses, ['licenses']);
  assert.deepEqual(rows(webpack)[0], ['pkg:npm/%40jest/schemas@30.4.1', '30.4.1', 'registry', false, ['dev'], 5, 10]);
  assert.deepEqual(['acorn', 'less', 'image-size'].map(name => {
    const { direct, groups } = webpack.packages.find(pkg => pkg.name === name)!;
    return [name, direct, groups];
  }), [['acorn', true, []], ['less', true, ['dev']], ['image-size', false, ['dev', 'optional']]]);
});

test('yarn returns an error for malformed, truncated and unsupported input without hanging', () => {
  const simple = resource('cases/simple/yarn-berry-v8.lock');
  const legacy = resource('cases/simple/yarn-classic.lock');
  const invalid = [
    '', '# just a comment', 'not a lockfile', '{"lockfileVersion": 3}', 'foo:\n  version "1.0.0"', '@foo@1.0.0:\n  version "1.0.0"',
    'foo@^1:\n  "version" "1.0.0"\n  resolved', 'foo@^1:\n\tversion "1.0.0"', 'foo@^1:\n  dependencies:\n      deep "1"',
    'foo@^1:\n  version "1.0.0"\n  version "1.0.1"', 'foo@^1:\n  resolved "x"', '"foo@^1:\n  version "1.0.0"',
    legacy.slice(0, legacy.indexOf('resolved') + 14), legacy + 'ms@2.1.3:\n  version "2.1.3"\n',
    simple.slice(0, simple.indexOf('"lodash@npm:4.17.21":') + 30), simple.slice(0, simple.lastIndexOf('resolution') + 20),
    simple.replace('  version: 8', '  version: 3'), simple.replace('  version: 8', '  version: 11'),
    simple.replace('__metadata:\n  version: 8\n  cacheKey: 10c0\n', '__metadata:\n'),
    simple.replace('  resolution: "ms@npm:2.1.3"\n', ''), simple.replace('    ms: "npm:2.1.3"', '   ms: "npm:2.1.3"'),
    simple + '"ms@npm:2.1.3":\n  version: 2.1.3\n  resolution: "ms@npm:2.1.3"\n',
    simple.replace('"ms@npm:2.1.3":', '"ms@npm:2.1.3, lodash@npm:4.17.21":'),
    simple.replace('"ms@npm:2.1.3":', '? "ms@npm:2.1.3"\n  :'),
    '__metadata:\n  version: 8\n' + Array.from({ length: 20 }, (_, depth) => '  '.repeat(depth) + 'k:').join('\n') + '\n',
    '__metadata:\n  version: 8\n\n"a@npm:1":\n  version: 1\n  resolution: "a@patch:a"\n',
  ];
  for (const text of invalid) {
    const result = parse({ path: 'yarn.lock', text });
    assert.ok('error' in result, JSON.stringify(text.slice(-60)));
    assert.equal(result.error.code, 'invalid-input');
  }
});

test('yarn keeps file-controlled keys out of object prototypes and stays linear on large input', () => {
  const hostile = ['__metadata:', '  version: 8', '', '"__proto__@workspace:.":', '  version: 0.0.0-use.local',
    '  resolution: "__proto__@workspace:."', '  dependencies:', '    constructor: "npm:1.0.0"', '    __proto__: "npm:1.0.0"',
    '  languageName: unknown', '  linkType: soft', '', '"constructor@npm:1.0.0, __proto__@npm:1.0.0":', '  version: 1.0.0',
    '  resolution: "constructor@npm:1.0.0"', '  languageName: node', '  linkType: hard', ''].join('\n');
  const manifests = { 'package.json': '{"__proto__": {"polluted": true}, "dependencies": {"__proto__": "1.0.0"},'
    + ' "resolutions": {"__proto__": "1.0.0"}, "workspaces": ["*", "**/**/**/**/**/*"]}' };
  const graph = read(hostile, manifests);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.deepEqual(graph.edges, [{ from: 'pkg:npm/__proto__@0.0.0-use.local', to: 'pkg:npm/constructor@1.0.0' }]);
  assert.deepEqual(graph.losses, ['groups', 'licenses']);

  const count = 20000;
  const large = ['# yarn lockfile v1', ''];
  for (let index = 0; index < count; index++) {
    large.push(`p${index}@^1.0.0:`, '  version "1.0.0"', `  resolved "${tarball('p' + index)}"`,
      ...index + 1 < count ? ['  dependencies:', `    p${index + 1} "^1.0.0"`] : [], '');
  }
  const started = performance.now();
  const chain = read(large.join('\n'), { 'package.json': JSON.stringify({ dependencies: { p0: '^1.0.0' },
    workspaces: ['*'.repeat(500) + 'x', '**/'.repeat(200) + 'x'] }), [`${'a/'.repeat(300)}package.json`]: '{}' });
  assert.equal(chain.packages.length, count);
  assert.equal(chain.edges.length, count);
  assert.ok(chain.packages.every(pkg => pkg.direct === (pkg.name === 'p0')));
  assert.ok(performance.now() - started < 10000);
});
