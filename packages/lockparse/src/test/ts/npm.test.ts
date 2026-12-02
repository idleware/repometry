import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { detect, parse } from '../../main/ts/index.js';
import type { LockGraph, LockInput } from '../../main/ts/index.js';

const path = 'example/package-lock.json';
const root = 'pkg:npm/case-simple@0.0.0';
const lodash = 'pkg:npm/lodash@4.17.21';
const ms = 'pkg:npm/ms@2.1.3';
const fixture = (name: string) => readFileSync(new URL(`../../../../src/test/fixtures/npm/${name}.json`, import.meta.url), 'utf8');

function graph(input: LockInput): LockGraph {
  const result = parse(input);
  assert.ok(!('error' in result), 'error' in result ? result.error.message : undefined);
  return result;
}

const edgesFrom = (graph: LockGraph, id: string) => graph.edges.filter(edge => edge.from === id).map(edge => edge.to);

const read = (lock: unknown) => graph({ path, text: JSON.stringify(lock, null, 2) });

test('npm detects both lockfile names and reads v2 packages, root requirements and source spans', () => {
  const text = fixture('simple-v2');
  assert.equal(detect(path, text), 'npm');
  assert.equal(detect('example/npm-shrinkwrap.json', text), 'npm');
  const result = graph({ path: 'example/npm-shrinkwrap.json', text, detectPublicRegistry: true });
  assert.equal(result.ecosystem, 'npm');
  assert.deepEqual(result.roots, [root]);
  assert.deepEqual(edgesFrom(result, root), [lodash, ms]);
  assert.deepEqual(result.losses, []);
  const dependency = result.packages.find(({ id }) => id === lodash)!;
  assert.equal(dependency.direct, true);
  assert.equal(dependency.source, 'registry');
  assert.equal(dependency.publicRegistry, true);
  assert.match(dependency.integrity!, /^sha512-/);
  const lines = text.split('\n');
  assert.match(lines[dependency.line - 1]!, /"node_modules\/lodash": \{/);
  assert.match(lines[dependency.endLine - 1]!, /^\s*},?$/);
  assert.equal(graph({ path, text }).packages.find(({ id }) => id === lodash)?.publicRegistry, undefined);
});

test('v1 companion manifests distinguish direct packages from hoisted packages', () => {
  const text = fixture('simple-v1');
  const treeOnly = graph({ path, text });
  assert.deepEqual(treeOnly.roots, [root]);
  assert.deepEqual(treeOnly.edges, []);
  assert.deepEqual(treeOnly.losses, ['edges', 'direct', 'licenses']);
  assert.equal(treeOnly.packages.find(({ id }) => id === lodash)?.direct, 'unknown');
  const result = graph({ path, text, manifests: { 'example/package.json': '{"dependencies":{"lodash":"4.17.21"}}' } });
  assert.deepEqual(result.losses, ['licenses']);
  assert.deepEqual(edgesFrom(result, root), [lodash]);
  assert.equal(result.packages.find(({ id }) => id === lodash)?.direct, true);
  assert.equal(result.packages.find(({ id }) => id === ms)?.direct, false);
});

test('v1 resolves requires to the nearest copy and recognizes npm aliases and registry-relative tarballs', () => {
  const text = JSON.stringify({ name: 'v1', lockfileVersion: 1, dependencies: {
    requester: { version: '2', requires: { shared: '1', hoisted: '1' }, dependencies: {
      shared: { version: '1', dev: true, bundled: true },
    } },
    shared: { version: '2' },
    hoisted: { version: 'npm:@scope/target@1.2.3', resolved: '@scope/target/-/target-1.2.3.tgz', optional: true },
  } }, null, 2);
  const result = graph({ path, text, recordLocalPackageEvidence: true });
  const requester = 'pkg:npm/requester@2';
  const target = 'pkg:npm/%40scope/target@1.2.3';
  assert.deepEqual(edgesFrom(result, requester), ['pkg:npm/shared@1', target]);
  const nested = result.packages.find(({ id }) => id === 'pkg:npm/shared@1')!;
  assert.deepEqual(nested.groups, ['dev', 'inBundle']);
  assert.match(text.split('\n')[nested.line - 1]!, /^        "shared": \{/);
  const aliased = result.packages.find(({ id }) => id === target)!;
  assert.equal(aliased.installName, 'hoisted');
  assert.equal(aliased.source, 'registry');
  assert.equal(aliased.publicRegistry, undefined);
  assert.deepEqual(aliased.groups, ['optional']);
});

test('v2 workspace links resolve to the workspace root package without duplicating its identity', () => {
  const result = graph({ path, text: fixture('workspaces-v2') });
  assert.deepEqual(result.roots, ['pkg:npm/workspace-simple', 'pkg:npm/a@1.0.0', 'pkg:npm/b@1.0.0']);
  assert.deepEqual(result.packages.map(({ id }) => id), result.roots);
  assert.deepEqual(result.edges, [{ from: 'pkg:npm/a@1.0.0', to: 'pkg:npm/b@1.0.0' }]);
  assert.equal(result.packages[2]?.direct, true);
  assert.equal(result.packages[2]?.source, 'path');
});

test('v3 preserves bundled and peer group information and peer edges', () => {
  const bundled = graph({ path, text: fixture('bundled-v3') });
  assert.deepEqual(bundled.packages.find(({ id }) => id === ms)?.groups, ['prod', 'inBundle']);
  const peers = graph({ path, text: fixture('peers-v3') });
  assert.ok(edgesFrom(peers, 'pkg:npm/react-dom@18.2.0').includes('pkg:npm/react@18.2.0'));
  const result = read({ lockfileVersion: 3, packages: {
    '': { name: 'root', optionalDependencies: { uninstalled: '*' } },
    'node_modules/peer': { version: '1', dev: true, optional: true, peer: true, devOptional: true, inBundle: true },
  } });
  assert.deepEqual(result.packages[1]?.groups, ['dev', 'optional', 'peer', 'devOptional', 'inBundle']);
  assert.deepEqual(result.losses, []);
});

test('modern duplicate alias identities keep distinct installation paths and recorded git evidence', () => {
  const text = fixture('aliases-v3');
  const result = graph({ path, text, recordLocalPackageEvidence: true });
  const copies = result.packages.filter(({ name }) => name === '@sindresorhus/is');
  assert.deepEqual(copies.map(({ id, installName }) => [id, installName]), [
    ['pkg:npm/%40sindresorhus/is@6.3.1?install_path=%2Fnode_modules%2Fis-git', 'is-git'],
    ['pkg:npm/%40sindresorhus/is@6.3.1?install_path=%2Fnode_modules%2Fis-github', 'is-github'],
  ]);
  for (const copy of copies) {
    assert.equal(copy.license, 'MIT');
    assert.equal(copy.source, 'git');
    assert.equal(copy.sourceRevision, '47f49741eacf0a3678684738159a87c2011bb026');
    assert.ok(edgesFrom(result, result.roots[0]!).includes(copy.id));
  }
  assert.deepEqual(graph({ path, text, recordLocalPackageEvidence: true }), result);
});

test('modern installs keep shadowed versions distinct and report incomplete required edges', () => {
  const result = read({ lockfileVersion: 3, packages: {
    '': { name: 'parent', dependencies: { child: '*', shared: '*' } },
    'node_modules/child': { version: '2', dependencies: { shared: '*', missing: '*' } },
    'node_modules/child/node_modules/shared': { version: '1' },
    'node_modules/shared': { version: '1' },
  } });
  const nested = 'pkg:npm/shared@1?install_path=%2Fnode_modules%2Fchild%2Fnode_modules%2Fshared';
  const hoisted = 'pkg:npm/shared@1?install_path=%2Fnode_modules%2Fshared';
  assert.deepEqual(edgesFrom(result, 'pkg:npm/child@2'), [nested]);
  assert.deepEqual(edgesFrom(result, 'pkg:npm/parent'), ['pkg:npm/child@2', hoisted]);
  assert.equal(result.packages.find(({ id }) => id === nested)?.direct, false);
  assert.equal(result.packages.find(({ id }) => id === hoisted)?.direct, true);
  assert.deepEqual(result.losses, ['edges']);
});

test('npm handles own JSON keys and stops on malformed versions or excessive nesting', () => {
  const text = '{"lockfileVersion":3,"packages":{"":{"name":"root","dependencies":{"__proto__":"1"}},"node_modules/__proto__":{"version":"1"}}}';
  const result = graph({ path, text });
  assert.deepEqual(result.edges, [{ from: 'pkg:npm/root', to: 'pkg:npm/__proto__@1' }]);
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'version'), false);
  for (const invalid of ['{', '{"lockfileVersion":4}', '{"lockfileVersion":3,"packages":[]}', '['.repeat(130) + ']'.repeat(130)]) {
    assert.equal('error' in parse({ path, text: invalid }), true);
  }
});
