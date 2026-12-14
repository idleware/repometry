import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from '../../main/ts/index.js';

const lock = [
  '[metadata]',
  'lock_version = "4.5.1"',
  'groups = ["default", "qa"]',
  '[[package]]',
  'name = "app-dep"',
  'version = "1.0"',
  'groups = ["default"]',
  'dependencies = ["leaf[tls]==2.0"]',
  '[[package]]',
  'name = "leaf"',
  'version = "2.0"',
  'groups = ["qa"]',
  '[[package]]',
  'name = "leaf"',
  'version = "2.0"',
  'extras = ["tls"]',
  'groups = ["default"]',
  'files = [{file = "leaf.whl", hash = "sha256:deadbeef"}]',
].join('\n');

test('PDM preserves variant pins, native groups, lock spans and direct declarations', () => {
  const project = '[project]\nname = "root"\nversion = "1.0"\ndependencies = ["app-dep"]\n'
    + '[dependency-groups]\nqa = ["leaf"]\nunused = ["other"]\n';
  const graph = parse({ path: 'python/pdm.lock', text: lock, manifests: { 'python/pyproject.toml': project } });
  assert.ok(!('error' in graph));
  const [app, leaf, tls] = graph.packages;
  assert.deepEqual(graph.roots, ['pkg:pypi/root@1.0']);
  assert.equal(app?.direct, true);
  assert.equal(leaf?.direct, true);
  assert.equal(tls?.direct, false);
  assert.notEqual(leaf?.id, tls?.id);
  assert.deepEqual(tls?.groups, ['default']);
  assert.equal(tls?.integrity, 'sha256:deadbeef');
  assert.deepEqual([tls?.line, tls?.endLine], [13, 18]);
  assert.deepEqual(graph.edges, [
    { from: app?.id, to: tls?.id },
    { from: graph.roots[0], to: app?.id },
    { from: graph.roots[0], to: leaf?.id },
  ]);
  assert.deepEqual(graph.losses, ['licenses']);
});

test('PDM reads path packages, leaves absent groups unknown and rejects an unknown lock version', () => {
  const text = '[metadata]\nlock_version = "4.0"\n[[package]]\nname = "local"\npath = "../local"\n';
  const graph = parse({ path: 'pdm.lock', text });
  assert.ok(!('error' in graph));
  assert.equal(graph.packages[0]?.id, 'pkg:pypi/local');
  assert.equal(graph.packages[0]?.source, 'path');
  assert.ok(graph.losses.includes('groups'));
  assert.ok('error' in parse({ path: 'pdm.lock', text: text.replace('4.0', '9.0') }));
});

test('PDM reads default, optional-group and tool.pdm development requirements as direct dependencies', () => {
  const names = ['a', 'b', 'c', 'd'];
  const text = '[metadata]\nlock_version = "4.5.1"\ngroups = ["default", "extra", "dev"]\n'
    + names.map(name => `[[package]]\nname = "${name}"\nversion = "1.0"\ngroups = ["default", "extra", "dev"]\n`).join('');
  const project = ['[project]', 'name = "s"', 'version = "1"', 'dependencies = ["a"]', '[project.optional-dependencies]', 'extra = ["b"]',
    '[tool.pdm.dev-dependencies]', 'dev = ["c"]'].join('\n');
  const graph = parse({ path: 'pdm.lock', text, manifests: { 'pyproject.toml': project } });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.packages.map(row => [row.name, row.direct]), [['a', true], ['b', true], ['c', true], ['d', false]]);
  assert.deepEqual(graph.losses, ['licenses']);
});
