import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect, parse } from '../../main/ts/index.js';

const manifest = {
  version: 3,
  dependencies: {
    desktop: {
      framework: 'net9.0',
      dependencies: {
        'Acme.Tool': { type: 'Direct', resolved: '1.0.0', contentHash: 'bW9jaw==', dependencies: { 'Acme.Core': '1.0.0' } },
        'Acme.Core': { type: 'CentralTransitive', resolved: '1.1.0' },
        local: { type: 'Project', dependencies: { 'Acme.Core': '[1.0.0, )' } },
      },
    },
    server: {
      framework: 'net9.0',
      dependencies: {
        'acme.tool': { type: 'Transitive', resolved: '1.0.0', contentHash: 'bW9jaw==', dependencies: { 'ACME.CORE': '2.0.0' } },
        'Acme.Core': { type: 'Transitive', resolved: '2.0.0' },
      },
    },
  },
};

test('NuGet preserves aliases, exact roles and edges scoped to each target', () => {
  const path = 'module/packages.lock.json';
  const text = JSON.stringify(manifest, null, 2);
  assert.equal(detect(path, text), 'nuget');
  const graph = parse({ path, text });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.packages.map(({ id, direct, groups, source, integrity }) => [id, direct, groups, source, integrity]), [
    ['pkg:nuget/Acme.Tool@1.0.0', true, ['desktop', 'Direct', 'server', 'Transitive'], 'unknown', 'sha512:bW9jaw=='],
    ['pkg:nuget/Acme.Core@1.1.0', false, ['desktop', 'CentralTransitive'], 'unknown', undefined],
    ['pkg:nuget/local', 'unknown', ['desktop', 'Project'], 'path', undefined],
    ['pkg:nuget/Acme.Core@2.0.0', false, ['server', 'Transitive'], 'unknown', undefined],
  ]);
  assert.deepEqual(graph.edges, [
    { from: 'pkg:nuget/Acme.Tool@1.0.0', to: 'pkg:nuget/Acme.Core@1.1.0' },
    { from: 'pkg:nuget/local', to: 'pkg:nuget/Acme.Core@1.1.0' },
    { from: 'pkg:nuget/Acme.Tool@1.0.0', to: 'pkg:nuget/Acme.Core@2.0.0' },
  ]);
  const row = graph.packages[0]!;
  assert.match(text.split('\n')[row.line - 1]!, /Acme\.Tool/);
  assert.deepEqual(graph.losses, ['roots', 'direct', 'licenses']);
});

test('NuGet v1 and v2 resolve shapes and flag absent links', () => {
  const path = 'packages.lock.json';
  for (const version of [1, 2]) {
    const text = JSON.stringify({ version, dependencies: {
      'net8.0': { foo: { type: 'Direct', resolved: '1.0.0', dependencies: { unknown: '1.0.1' } } },
    } });
    const graph = parse({ path, text });
    assert.ok(!('error' in graph));
    assert.deepEqual(graph.losses, ['roots', 'edges', 'licenses']);
    assert.deepEqual(graph.edges, []);
  }
  assert.ok('error' in parse({ path, text: JSON.stringify({ ...manifest, version: 4 }) }));
});
