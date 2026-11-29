import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect, parse } from '../../main/ts/index.js';

const one = 'sha256:' + 'a'.repeat(64);
const two = 'sha256:' + 'b'.repeat(64);
const lock = JSON.stringify({
  _meta: { 'pipfile-spec': 6, sources: [{ name: 'pypi', url: 'https://pypi.org/simple' }], hash: { sha256: 'manifest-only' }},
  default: {
    foo: { index: 'pypi', version: '==1.0.0', hashes: [one] },
    helper: { version: '==3.0.0', hashes: [one, two] },
  },
  develop: {
    foo: { version: '==1.0.0', hashes: [one] },
    runner: { git: 'https://example.org/runner', ref: 'abc123' },
  },
  docs_site: {
    foo: { version: '==2.0.0', hashes: [two] },
  },
}, null, 2);

test('Pipenv coalesces coordinates across categories while keeping pins and native category names', () => {
  const path = 'project/Pipfile.lock';
  assert.equal(detect(path, lock), 'pipenv');
  const graph = parse({ path, text: lock, manifests: {
    'project/Pipfile': [
      '[packages]', 'foo = "==1.0.0"',
      '[dev-packages]', 'runner = {git = "https://example.org/runner", ref = "main"}',
      '[docs_site]', 'foo = "==2.0.0"',
    ].join('\n'),
  } });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.packages.map(({ id, source, groups, direct, integrity }) => [id, source, groups, direct, integrity]), [
    ['pkg:pypi/foo@1.0.0', 'registry', ['default', 'develop'], true, one],
    ['pkg:pypi/helper@3.0.0', 'registry', ['default'], false, undefined],
    ['pkg:pypi/runner', 'git', ['develop'], true, undefined],
    ['pkg:pypi/foo@2.0.0', 'registry', ['docs_site'], true, two],
  ]);
  const first = graph.packages[0]!;
  assert.match(lock.split('\n')[first.line - 1]!, /"foo"/);
  assert.equal(lock.split('\n')[first.endLine - 1]!.trim(), '},');
  assert.deepEqual(graph.losses, ['edges', 'roots', 'licenses', 'integrity']);
});

test('Pipenv declines mismatched companions and invalid JSON rows without guessing directness', () => {
  const path = 'Pipfile.lock';
  const stale = parse({ path, text: lock, manifests: { Pipfile: '[packages]\nfoo = "==2.0.0"' } });
  assert.ok(!('error' in stale));
  assert.ok(stale.packages.every(row => row.direct === 'unknown'));
  assert.ok(stale.losses.includes('direct'));
  const values = ['', lock.slice(0, -2), lock.replace('"==1.0.0"', '">=1.0.0"'), lock + ' !'];
  for (const text of values) assert.ok('error' in parse({ path, text }));
});
