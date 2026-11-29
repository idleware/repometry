import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from '../../main/ts/index.js';

const snapshot = [
  '# carton snapshot format: version 1.0',
  'DISTRIBUTIONS',
  '  App-0.1',
  '    pathname: A/AB/ABC/App-0.1.tar.gz',
  '    provides:',
  '      App undef',
  '    requirements:',
  '      Lib::API >= 0.2, < 2.0',
  '      perl 5.006',
  '  Lib-v1.2.3-TRIAL',
  '    pathname: X/XY/XYZ/Lib-v1.2.3-TRIAL.zip',
  '    provides:',
  '      Lib::API v1.2.3',
  '    requirements:',
].join('\r\n');

test('Carton links unambiguous module requirements and retains archive identity and lines', () => {
  const graph = parse({ path: 'perl/cpanfile.snapshot', text: snapshot });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.packages, [
    { id: 'pkg:cpan/App@0.1?author=ABC', name: 'App', version: '0.1', source: 'registry', groups: [], direct: 'unknown', line: 3, endLine: 9 },
    { id: 'pkg:cpan/Lib@v1.2.3-TRIAL?author=XYZ&ext=zip', name: 'Lib', version: 'v1.2.3-TRIAL', source: 'registry', groups: [], direct: 'unknown', line: 10, endLine: 14 },
  ]);
  assert.deepEqual(graph.edges, [{ from: graph.packages[0]!.id, to: graph.packages[1]!.id }]);
  assert.deepEqual(graph.losses, ['roots', 'direct', 'groups', 'licenses']);
});

test('Carton reports ambiguous providers and opaque archive coordinates', () => {
  const graph = parse({ path: 'cpanfile.snapshot', text: snapshot + '\n' + [
    '  Forked-Lib',
    '    pathname: https://example.invalid/release.tar.gz',
    '    provides:',
    '      Lib::API 2.1',
    '    requirements:',
  ].join('\n') });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.edges, []);
  assert.equal(graph.packages[2]?.source, 'url');
  assert.equal(graph.packages[2]?.version, undefined);
  assert.ok(graph.losses.includes('resolution'));
  assert.ok(graph.losses.includes('edges'));
});

test('Carton rejects an unknown snapshot version and incomplete records', () => {
  for (const text of ['', snapshot.replace('version 1.0', 'version 9.0'), snapshot.slice(0, snapshot.lastIndexOf('\n'))]) {
    const result = parse({ path: 'cpanfile.snapshot', text });
    assert.ok('error' in result);
    assert.equal(result.error.code, 'invalid-input');
  }
});
