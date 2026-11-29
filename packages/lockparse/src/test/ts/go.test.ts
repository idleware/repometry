import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect, parse } from '../../main/ts/index.js';

const mod = [
  'module example.test/root',
  'go 1.23',
  'require (',
  '  example.test/original v1.2.3// indirect; see build constraints',
  '  example.test/local v0.0.0',
  '  example.test/steady "v1.0.0" // indirect only when explicitly marked',
  '  example.test/excluded v0.3.0',
  ')',
  'exclude example.test/excluded v0.3.0',
  'replace (',
  '  example.test/original => example.test/fork v1.2.4',
  '  example.test/local v0.0.0 => "./local module"',
  '  example.test/not-requested => example.test/new v1.0.0',
  ')',
  'tool example.test/steady/tool',
].join('\r\n');

const sum = [
  'example.test/original v1.2.3 h1:AAAAAAAA=',
  'example.test/fork v1.2.4/go.mod h1:BBBBBBBB=',
  'example.test/fork v1.2.4 h1:CCCCCCCC=',
  'example.test/fork v1.2.5 h1:DDDDDDDD=',
  'example.test/steady v1.0.0/go.mod h1:EEEEEEEE=',
  'example.test/new v1.0.0 h1:FFFFFFFF=',
].join('\n');

test('Go keeps require provenance and source substitutions while go.sum supplies only matching file hashes', () => {
  const path = 'nested/go.mod';
  assert.equal(detect(path, mod), 'go');
  const graph = parse({ path, text: mod, manifests: { 'nested/go.sum': sum } });
  assert.ok(!('error' in graph));
  const root = 'pkg:golang/example.test/root';
  assert.deepEqual(graph.roots, [root]);
  assert.deepEqual(graph.packages.map(({ name, version, line, endLine, source, integrity, direct, groups }) =>
    [name, version, line, endLine, source, integrity, direct, groups]), [
    ['example.test/fork', 'v1.2.4', 4, 4, 'unknown', 'h1:CCCCCCCC=', false, ['indirect']],
    ['example.test/local', 'v0.0.0', 5, 5, 'path', undefined, true, []],
    ['example.test/steady', 'v1.0.0', 6, 6, 'unknown', undefined, true, []],
  ]);
  assert.deepEqual(graph.edges, graph.packages.map(({ id }) => ({ from: root, to: id })));
  assert.deepEqual(graph.losses, ['edges', 'licenses', 'resolution', 'groups']);
});

test('Go requires the exact companion path and accepts an empty checksum file', () => {
  const text = 'module example.test/root';
  assert.ok('error' in parse({ path: 'project/go.mod', text, manifests: { 'go.sum': '' } }));
  const graph = parse({ path: 'project/go.mod', text, manifests: { 'project/go.sum': '' } });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.packages, []);
  assert.deepEqual(graph.losses, []);
});

test('invalid Go blocks, bad quoted input and conflicting checksums return an error value', () => {
  const path = 'go.mod';
  for (const bad of ['require (', 'require "missing v0.0.1', 'require ( (', '/* garbage */', 'require "\x60bad" v1.0.0',
    'replace a.test/module => "bad\\q"']) {
    assert.ok('error' in parse({ path, text: 'module example.test/root\n' + bad, manifests: { 'go.sum': sum } }));
  }
  assert.ok('error' in parse({ path, text: mod, manifests: { 'go.sum': sum + '\nexample.test/fork v1.2.4 h1:ZZZZZZZZ=' } }));
});
