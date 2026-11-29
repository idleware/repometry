import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect, parse } from '../../main/ts/index.js';

const checksum = 'sha256:' + 'a'.repeat(64);
const extra = 'sha256:' + 'b'.repeat(64);
const lock = [
  'version = 1',
  'revision = 5',
  '[manifest]',
  'members = ["app", "tools"]',
  'build-constraints = [{name = "builder", specifier = "==1.0"}]',
  '',
  '[[package]]',
  'name = "app"',
  'source = {editable = "."}',
  'dependencies = [{name = "base", version = "1.0", source = {registry = "https://example.org/simple"}}]',
  '[package.dev-dependencies]',
  'workstation = [{name = "base", version = "2.0"}]',
  '',
  '[[package]]',
  'name = "tools"',
  'version = "1.2.0"',
  'source = {virtual = "tools"}',
  'dependencies = [{name = "app"}]',
  '',
  '[[package]]',
  'name = "base"',
  'version = "1.0"',
  'source = {registry = "https://example.org/simple"}',
  'sdist = {url = "https://example.org/one.tar.gz", hash = "' + checksum + '"}',
  '',
  '[[package]]',
  'name = "base"',
  'version = "2.0"',
  'source = {registry = "https://example.org/other"}',
  'wheels = [{url = "https://example.org/two.whl", hash = "' + checksum + '"},',
  ' {url = "https://example.org/three.whl", hash = "' + extra + '"}]',
].join('\n');

test('uv keeps unversioned workspace roots, exact source matches and native groups', () => {
  const path = 'uv.lock';
  assert.equal(detect(path, lock), 'uv');
  const graph = parse({ path, text: lock });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.roots, ['pkg:pypi/app', 'pkg:pypi/tools@1.2.0']);
  assert.deepEqual(graph.packages.map(({ id, version, line, endLine, direct, groups, integrity }) =>
    [id, version, line, endLine, direct, groups, integrity]), [
    ['pkg:pypi/app', undefined, 7, 12, true, [], undefined],
    ['pkg:pypi/tools@1.2.0', '1.2.0', 14, 18, false, [], undefined],
    ['pkg:pypi/base@1.0', '1.0', 20, 24, true, [], checksum],
    ['pkg:pypi/base@2.0', '2.0', 26, 31, true, ['workstation'], undefined],
  ]);
  assert.deepEqual(graph.edges, [
    { from: 'pkg:pypi/app', to: 'pkg:pypi/base@1.0' },
    { from: 'pkg:pypi/app', to: 'pkg:pypi/base@2.0' },
    { from: 'pkg:pypi/tools@1.2.0', to: 'pkg:pypi/app' },
  ]);
  assert.deepEqual(graph.losses, ['groups', 'licenses', 'integrity']);
});

test('uv does not choose ambiguous versions or attach guessed member information', () => {
  const graph = parse({ path: 'uv.lock', text: lock.replace('members = ["app", "tools"]', 'members = ["app", "missing"]')
    .replace('name = "base", version = "2.0"', 'name = "base"') });
  assert.ok(!('error' in graph));
  assert.equal(graph.packages.find(pkg => pkg.id === 'pkg:pypi/base@2.0')?.direct, 'unknown');
  assert.deepEqual(graph.roots, ['pkg:pypi/app']);
  assert.deepEqual(graph.losses, ['edges', 'roots', 'direct', 'groups', 'licenses', 'integrity']);
});

test('uv declines unsupported versions and conflicting or malformed package input', () => {
  for (const text of ['', lock.replace('version = 1', 'version = "1"'),
    lock.replace('source = {editable = "."}', 'source = {editable = ".", virtual = "."}'),
    lock.replace('name = "base", version = "2.0"', 'version = "2.0"'), lock.slice(0, -8)]) {
    assert.ok('error' in parse({ path: 'uv.lock', text }));
  }
});
