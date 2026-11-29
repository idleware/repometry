import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect, parse } from '../../main/ts/index.js';

const lock = {
  R: { Version: '4.4.0' },
  Packages: {
    sample: { Package: 'sample', Version: '1.2.3', Source: 'GitHub', Hash: 'lock-record-only',
      License: 'GPL (>= 2) + file LICENSE', Depends: 'R (>= 4.3), child (>= 1.0)',
      Imports: ['child'], Suggests: 'testRunner, absentOptional' },
    child: { Package: 'child', Version: '1.0.0', Source: 'Repository', Requirements: [] },
    testRunner: { Package: 'testRunner', Version: '3.0', Source: 'Bioconductor', Requirements: ['child'] },
  },
};

test('renv keeps declared licenses and both legacy and modern dependency records', () => {
  const path = 'stats/renv.lock';
  const text = JSON.stringify(lock, null, 2);
  assert.equal(detect(path, text), 'renv');
  const graph = parse({ path, text });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.packages.map(({ id, source, direct, license, integrity }) => [id, source, direct, license, integrity]), [
    ['pkg:cran/sample@1.2.3', 'git', 'unknown', 'GPL (>= 2) + file LICENSE', undefined],
    ['pkg:cran/child@1.0.0', 'registry', 'unknown', undefined, undefined],
    ['pkg:cran/testRunner@3.0', 'registry', 'unknown', undefined, undefined],
  ]);
  assert.deepEqual(graph.edges, [
    { from: 'pkg:cran/sample@1.2.3', to: 'pkg:cran/child@1.0.0' },
    { from: 'pkg:cran/sample@1.2.3', to: 'pkg:cran/testRunner@3.0' },
    { from: 'pkg:cran/testRunner@3.0', to: 'pkg:cran/child@1.0.0' },
  ]);
  assert.match(text.split('\n')[graph.packages[0]!.line - 1]!, /"sample":/);
  assert.deepEqual(graph.losses, ['roots', 'direct', 'groups', 'licenses']);
});

test('renv marks incomplete required links and declines invalid package shapes', () => {
  const path = 'renv.lock';
  const text = JSON.stringify(lock).replace('child (>= 1.0)', 'missing (>= 1.0)');
  const graph = parse({ path, text });
  assert.ok(!('error' in graph));
  assert.ok(graph.losses.includes('edges'));
  for (const value of ['', text.slice(0, -5), text.replace('"1.2.3"', 'null'), text.replace('["child"]', '[{}]')]) {
    assert.ok('error' in parse({ path, text: value }));
  }
});
