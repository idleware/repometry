import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect, parse } from '../../main/ts/index.js';

const checksum = 'a'.repeat(64);
const old = 'b'.repeat(64);
const text = [
  '%{',
  ' "app": {:hex, :actual_app, "1.0.0", "' + old + '", [:mix],',
  '   [{:lib, "~> 2.0", [hex: :lib_artifact, repo: "hexpm", optional: false]},',
  '    {:optional_tool, "~> 1.0", [hex: :optional_tool, optional: true]}],',
  '   "hexpm", "' + checksum + '"},',
  ' "lib" => {:hex, :lib_artifact, "2.0.0", "' + old + '", [:mix], [], "hexpm:repo"},',
  ' "external": {:git, "https://git.example/project", "aa11", [branch: "test#branch", submodules: true]},',
  '}',
].join('\n');

test('Mix reads literal records, retains aliases in edges and distinguishes Hex digests from Git pins', () => {
  const path = 'apps/mix.lock';
  assert.equal(detect(path, text), 'mix');
  const graph = parse({ path, text });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.packages.map(({ id, version, line, endLine, source, integrity }) => [id, version, line, endLine, source, integrity]), [
    ['pkg:hex/actual_app@1.0.0', '1.0.0', 2, 5, 'registry', 'sha256:' + checksum],
    ['pkg:hex/lib_artifact@2.0.0?repository=hexpm%3Arepo', '2.0.0', 6, 6, 'registry', undefined],
    ['pkg:hex/external@aa11', undefined, 7, 7, 'git', undefined],
  ]);
  assert.deepEqual(graph.edges, [{ from: 'pkg:hex/actual_app@1.0.0', to: 'pkg:hex/lib_artifact@2.0.0?repository=hexpm%3Arepo' }]);
  assert.deepEqual(graph.losses, ['edges', 'roots', 'direct', 'groups', 'licenses', 'integrity']);
});

test('Mix declines arbitrary expressions, duplicate aliases and unbounded containers', () => {
  const path = 'mix.lock';
  for (const source of ['', 'anything()', '%{ a: File.read("data") }', '%{foo: {:hex, :foo, "1.1.0"}, foo: {:hex, :foo, "1.1.0"}}',
    '%{tuple: {:git, "web", "sha", [' + '['.repeat(5000), text.slice(0, -4)]) {
    assert.ok('error' in parse({ path, text: source }));
  }
});
