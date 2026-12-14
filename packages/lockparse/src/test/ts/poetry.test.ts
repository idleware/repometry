import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect, parse } from '../../main/ts/index.js';

const artifact = 'sha256:' + 'a'.repeat(64);
const alternative = 'sha256:' + 'b'.repeat(64);
const modern = [
  '[[package]]',
  'name = "Root_Tool"',
  'version = "1.2.0"',
  'groups = ["main", "custom_ci"]',
  'files = [{file = "root_tool.whl", hash = "' + artifact + '"}]',
  '[package.dependencies]',
  'term = [{version = "==1.0.0"}, {version = "==2.0.0", source = "other"}]',
  '',
  '[[package]]',
  'name = "term"',
  'version = "1.0.0"',
  'groups = ["main"]',
  'files = [',
  '  {file = "term.whl", hash = "' + artifact + '"},',
  '  {file = "term.tar.gz", hash = "' + alternative + '"},',
  ']',
  '',
  '[[package]]',
  'name = "term"',
  'version = "2.0.0"',
  'groups = ["custom_ci"]',
  '[package.source]',
  'type = "legacy"',
  'url = "https://example.test/python/simple/"',
  'reference = "other"',
  '',
  '[metadata]',
  'lock-version = "2.1"',
  'content-hash = "metadata-not-an-artifact"',
].join('\n');

test('Poetry preserves recorded groups, source ranges and unique artifact digests', () => {
  const path = 'project/poetry.lock';
  assert.equal(detect(path, modern), 'poetry');
  const graph = parse({ path, text: modern, manifests: {
    'project/pyproject.toml': [
      '[project]',
      'name = "Example.Project"',
      'version = "2.0.0"',
      'dependencies = ["root-tool ==1.2.0"]',
    ].join('\n'),
  } });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.roots, ['pkg:pypi/example-project@2.0.0']);
  assert.deepEqual(graph.packages.map(({ id, line, endLine, groups, direct, integrity }) =>
    [id, line, endLine, groups, direct, integrity]), [
    ['pkg:pypi/root-tool@1.2.0', 1, 7, ['main', 'custom_ci'], true, artifact],
    ['pkg:pypi/term@1.0.0', 9, 16, ['main'], false, undefined],
    ['pkg:pypi/term@2.0.0', 18, 25, ['custom_ci'], false, undefined],
  ]);
  assert.deepEqual(graph.edges, [
    { from: 'pkg:pypi/root-tool@1.2.0', to: 'pkg:pypi/term@1.0.0' },
    { from: 'pkg:pypi/root-tool@1.2.0', to: 'pkg:pypi/term@2.0.0' },
    { from: 'pkg:pypi/example-project@2.0.0', to: 'pkg:pypi/root-tool@1.2.0' },
  ]);
  assert.deepEqual(graph.losses, ['licenses', 'integrity']);
});

test('legacy Poetry categories and artifact hashes remain usable without a companion', () => {
  const graph = parse({ path: 'poetry.lock', text: [
    '[[package]]',
    'name = "pack"',
    'version = "3.0.0"',
    'category = "dev"',
    '[metadata]',
    'lock-version = "1.1"',
    '[metadata.files]',
    'pack = [{file = "pack.whl", hash = "' + artifact + '"}]',
  ].join('\n') });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.packages[0], { name: 'pack', version: '3.0.0', groups: ['dev'], id: 'pkg:pypi/pack@3.0.0',
    source: 'registry', direct: 'unknown', line: 1, endLine: 4, integrity: artifact });
  assert.deepEqual(graph.losses, ['edges', 'roots', 'direct', 'licenses']);
});

test('ambiguous package versions and dynamic manifests keep explicit losses', () => {
  const graph = parse({ path: 'poetry.lock', text: modern.replace('term = [{version = "==1.0.0"}, {version = "==2.0.0", source = "other"}]', 'term = "*"'),
    manifests: { 'pyproject.toml': '[project]\nname = "sample"\ndynamic = ["dependencies"]' } });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.edges, []);
  assert.ok(graph.packages.every(row => row.direct === 'unknown'));
  assert.deepEqual(graph.losses, ['edges', 'direct', 'licenses', 'integrity']);
});

test('malformed Poetry structures and excessively nested TOML do not escape error values', () => {
  for (const text of ['', '[[package]]\nname = "missing"\n[metadata]\nlock-version = "2.1"',
    modern + '\nlock-version = "2.1"', modern.replace('groups = ["main"]', 'groups = [true]'),
    modern + '\nextra = ' + '['.repeat(10000)]) assert.ok('error' in parse({ path: 'poetry.lock', text }));
});

const names = ['a', 'b', 'c', 'd', 'e'];
const declared = (path: string, text: string, pyproject: string) => {
  const graph = parse({ path, text, manifests: { 'pyproject.toml': pyproject } });
  assert.ok(!('error' in graph));
  return { direct: graph.packages.map(row => [row.name, row.direct]), edges: graph.edges.map(edge => edge.to.slice(9, 10)), losses: graph.losses };
};
const poetryLock = names.map(name => `[[package]]\nname = "${name}"\nversion = "1.0.0"\ngroups = ["main"]\n`).join('\n')
  + '\n[metadata]\nlock-version = "2.1"\n';

test('Poetry reads direct dependencies from the main, dev and named group tables and skips the Python constraint', () => {
  const pyproject = ['[tool.poetry]', 'name = "sample"', 'version = "1.0"', '[tool.poetry.dependencies]', 'python = "^3.9"', 'a = "^1"',
    '[tool.poetry.dev-dependencies]', 'b = "*"', '[tool.poetry.group.docs.dependencies]', 'c = {version = "^1"}'].join('\n');
  assert.deepEqual(declared('poetry.lock', poetryLock, pyproject), {
    direct: [['a', true], ['b', true], ['c', true], ['d', false], ['e', false]], edges: ['a', 'b', 'c'], losses: ['licenses'],
  });
});

test('Poetry reads optional dependencies and dependency groups of the project table, and a group entry that is a table leaves the rest unknown', () => {
  const project = ['[project]', 'name = "s"', 'version = "1"', 'dependencies = ["a>=1"]', '[project.optional-dependencies]', 'extra = ["b"]'];
  assert.deepEqual(declared('poetry.lock', poetryLock, project.join('\n')), {
    direct: [['a', true], ['b', true], ['c', false], ['d', false], ['e', false]], edges: ['a', 'b'], losses: ['licenses'],
  });
  assert.deepEqual(declared('poetry.lock', poetryLock, [...project, '[dependency-groups]', 'dev = ["c", {include-group = "x"}]'].join('\n')), {
    direct: [['a', true], ['b', true], ['c', true], ['d', 'unknown'], ['e', 'unknown']], edges: ['a', 'b', 'c'],
    losses: ['edges', 'direct', 'licenses'],
  });
});

test('Poetry leaves every package unknown when the manifest is not TOML or declares requirements in the wrong shape', () => {
  for (const pyproject of ['[tool.poetry\nname =', '[tool.poetry]\nname = "s"\ndependencies = ["a"]', '[project]\nname = "s"\ndependencies = "a"',
    '[project]\nname = "s"\ndependencies = [1]', '[project]\nname = "s"\n[dependency-groups]\ndev = "b"']) {
    assert.deepEqual(declared('poetry.lock', poetryLock, pyproject), {
      direct: names.map(name => [name, 'unknown']), edges: [], losses: ['edges', 'roots', 'direct', 'licenses'],
    }, pyproject);
  }
});
