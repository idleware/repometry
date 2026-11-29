import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from '../../main/ts/index.js';

test('Conan 2 keeps native roles and binary revisions without inferring edges', () => {
  const text = JSON.stringify({
    version: '0.5',
    requires: ['lib/1.0@user/stable#aaaa%120.5', ['bin/2.0#bbbb%123', { cc: 'ee', dd: null }]],
    build_requires: ['lib/1.0@user/stable#aaaa%121'],
    python_requires: [],
  }, null, 2);
  const graph = parse({ path: 'cpp/conan.lock', text });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.packages.map(pkg => pkg.id), [
    'pkg:conan/lib@1.0?channel=stable&rrev=aaaa&user=user',
    'pkg:conan/bin@2.0?package_id=cc&prev=ee&rrev=bbbb',
    'pkg:conan/bin@2.0?package_id=dd&rrev=bbbb',
  ]);
  assert.deepEqual(graph.packages[0]?.groups, ['requires', 'build_requires']);
  assert.deepEqual(graph.packages.map(pkg => [pkg.line, pkg.endLine]), [[4, 4], [5, 11], [5, 11]]);
  assert.deepEqual(graph.edges, []);
  assert.deepEqual(graph.losses, ['edges', 'roots', 'direct', 'licenses']);
});

test('Conan 1 links recorded graph nodes and recognises a local root without assuming node zero', () => {
  const text = JSON.stringify({ version: '0.4', graph_lock: { revisions_enabled: true, nodes: {
    1: { ref: 'lib/1.0#abc', package_id: 'bbb', prev: 'ccc', requires: ['2'], context: 'host' },
    2: { ref: 'dep/1.3', context: 'host' },
    9: { ref: 'root/1.0', path: './conanfile.py', requires: ['1'], python_requires: ['tool/2.0'], context: 'host' },
  } } }, null, 2);
  const graph = parse({ path: 'conan.lock', text });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.roots, ['pkg:conan/root@1.0']);
  assert.deepEqual(graph.packages.map(pkg => [pkg.id, pkg.direct]), [
    ['pkg:conan/lib@1.0?package_id=bbb&prev=ccc&rrev=abc', true],
    ['pkg:conan/dep@1.3', false],
    ['pkg:conan/tool@2.0', 'unknown'],
  ]);
  assert.deepEqual(graph.edges, [
    { from: graph.packages[0]?.id, to: graph.packages[1]?.id },
    { from: graph.roots[0], to: graph.packages[0]?.id },
  ]);
  assert.deepEqual(graph.losses, ['edges', 'direct', 'licenses']);
});

test('Conan rejects unknown versions, malformed references and non-list role values', () => {
  for (const text of ['{"version":"9"}', '{"version":"0.5","requires":["a/[>2]"]}', '{"version":"0.5","build_requires":{}}']) {
    assert.ok('error' in parse({ path: 'conan.lock', text }));
  }
});
