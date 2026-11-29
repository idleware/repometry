import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect, parse } from '../../main/ts/index.js';

test('Swift keeps version and revision pins across storage layouts', () => {
  const path = 'App.xcworkspace/xcshareddata/swiftpm/Package.resolved';
  const old = { version: 1, object: { pins: [{ package: 'HTTP', repositoryURL: 'https://example.test/Team/swift-http.git',
    state: { version: '1.1.0', branch: null, revision: 'abc' } }] } };
  const text = JSON.stringify(old, null, 2);
  assert.equal(detect(path, text), 'swift');
  const legacy = parse({ path, text });
  assert.ok(!('error' in legacy));
  assert.deepEqual(legacy.packages[0], { id: 'pkg:swift/example.test/Team/swift-http@1.1.0', name: 'HTTP', version: '1.1.0',
    source: 'git', groups: [], direct: 'unknown', line: 5, endLine: 13 });
  for (const version of [2, 3]) {
    const graph = parse({ path, text: JSON.stringify({ version, originHash: 'lock-wide', pins: [
      { identity: 'client', kind: 'remoteSourceControl', location: 'git@example.test:team/client.git', state: { branch: 'main', revision: 'def' } },
      { identity: 'example.shim', kind: 'registry', location: '', state: { version: '2.2.0' } },
    ] }) });
    assert.ok(!('error' in graph));
    assert.deepEqual(graph.packages.map(({ id, version, source, integrity }) => [id, version, source, integrity]), [
      ['pkg:swift/example.test/team/client@def', undefined, 'git', undefined],
      ['pkg:swift/example/shim@2.2.0', '2.2.0', 'registry', undefined],
    ]);
    assert.deepEqual(graph.losses, ['edges', 'roots', 'direct', 'groups', 'licenses']);
  }
});

test('Swift rejects corrupt or duplicate pins', () => {
  const path = 'Package.resolved';
  const pin = { identity: 'library', kind: 'registry', location: '', state: { version: '1.0.0' } };
  for (const text of ['', '{"version":2,"pins":[', '{"version":4,"pins":[]}',
    JSON.stringify({ version: 2, pins: [pin, pin] }), JSON.stringify({ version: 2, pins: [{ ...pin, state: {} }] })]) {
    assert.ok('error' in parse({ path, text }));
  }
});
