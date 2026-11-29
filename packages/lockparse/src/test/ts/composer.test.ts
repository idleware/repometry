import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect, parse } from '../../main/ts/index.js';

const text = JSON.stringify({
  packages: [
    { name: 'vendor/runtime', version: '1.0.0', source: { type: 'git' }, license: ['MIT'], require: { php: '>=8', 'vendor/helper': '^1' } },
    { name: 'vendor/helper', version: '1.4.0', dist: { type: 'zip', url: 'https://example.com/locked.zip' } },
  ],
  'packages-dev': [{ name: 'vendor/dev', version: '3.0.0', dist: { type: 'path' } }],
}, null, 2);

test('a Composer graph contains recorded package data and edges', () => {
  const path = 'subproject/composer.lock';
  assert.equal(detect(path, text), 'composer');
  const graph = parse({ path, text, manifests: { 'subproject/composer.json':
    '{"name":"demo/root","require":{"vendor/runtime":"1.0.0"},"require-dev":{"vendor/dev":"3.0.0"}}' } });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.roots, ['pkg:composer/demo/root']);
  assert.deepEqual(graph.edges, [
    { from: 'pkg:composer/vendor/runtime@1.0.0', to: 'pkg:composer/vendor/helper@1.4.0' },
    { from: 'pkg:composer/demo/root', to: 'pkg:composer/vendor/runtime@1.0.0' },
    { from: 'pkg:composer/demo/root', to: 'pkg:composer/vendor/dev@3.0.0' },
  ]);
  assert.deepEqual(graph.packages.map(({ name, source, groups, direct, license }) => [name, source, groups, direct, license]), [
    ['vendor/runtime', 'git', ['packages'], true, 'MIT'],
    ['vendor/helper', 'url', ['packages'], false, undefined],
    ['vendor/dev', 'path', ['packages-dev'], true, undefined],
  ]);
  const first = graph.packages[0]!;
  const lines = text.split('\n').slice(first.line - 1, first.endLine);
  assert.match(lines.join('\n'), /"name": "vendor\/runtime"/);
  assert.deepEqual(graph.losses, []);
});

test('Composer prefers a distribution archive and keeps only the needed license grouping', () => {
  const graph = parse({ path: 'composer.lock', text: JSON.stringify({ packages: [
    { name: 'vendor/archive', version: '1', source: { type: 'git' },
      dist: { type: 'zip', url: 'https://api.github.example/repos/vendor/archive/zipball/v1' },
      'notification-url': 'https://packagist.org/downloads/', license: ['MIT'] },
    { name: 'vendor/checkout', version: '1', source: { type: 'git' }, license: ['MIT AND (ISC OR BSD-3-Clause)', 'Apache-2.0'] },
    { name: 'vendor/file', version: '1', source: { type: 'git' }, dist: { type: 'file', url: 'https://vendor.example/archive.phar' } },
  ] }) });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.packages.map(({ source, license }) => [source, license]), [
    ['registry', 'MIT'], ['git', 'MIT AND (ISC OR BSD-3-Clause) OR Apache-2.0'], ['url', undefined],
  ]);
});

test('missing companion manifests and unresolved virtual packages leave explicit gaps', () => {
  const without = parse({ path: 'composer.lock', text });
  assert.ok(!('error' in without));
  assert.deepEqual(without.losses, ['edges', 'roots', 'direct']);
  assert.ok(without.packages.every(entry => entry.direct === 'unknown'));

  const withVirtual = parse({ path: 'composer.lock', text, manifests: { 'composer.json':
    '{"name":"demo/root","require":{"virtual/service":"*","vendor/runtime":"1.0.0"}}' } });
  assert.ok(!('error' in withVirtual));
  assert.deepEqual(withVirtual.losses, ['edges', 'direct']);
  assert.equal(withVirtual.packages.find(entry => entry.name === 'vendor/helper')?.direct, 'unknown');
});

test('truncation, excessive nesting and prototype-shaped input do not escape error values', () => {
  for (let index = 0; index < text.length; index++) {
    assert.ok('error' in parse({ path: 'composer.lock', text: text.slice(0, index) }));
  }
  const deep = '['.repeat(150) + ']'.repeat(150);
  assert.ok('error' in parse({ path: 'composer.lock', text: deep }));
  assert.ok('error' in parse({ path: 'composer.lock', text: '{"__proto__":{"packages":[]}}' }));
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'packages'), false);
});
