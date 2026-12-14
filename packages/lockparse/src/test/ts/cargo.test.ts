import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect, parse } from '../../main/ts/index.js';

const registry = 'registry+https://github.com/rust-lang/crates.io-index';
const privateRegistry = 'registry+https://example.org/index';
const checksum = 'f'.repeat(64);
const lock = [
  '# Automatically generated',
  '[root]',
  'name = "example"',
  'version = "1.0.0"',
  'dependencies = [',
  '  "shared 2.0.0 (' + privateRegistry + ')", # same version, different source',
  ']',
  '',
  '[[package]]',
  'name = "shared"',
  'version = "2.0.0"',
  'source = "' + privateRegistry + '"',
  'dependencies = ["leaf"]',
  '',
  '[[package]]',
  'name = "shared"',
  'version = "2.0.0"',
  'source = "' + registry + '"',
  '',
  '[[package]]',
  'name = "leaf"',
  'version = "0.1.0"',
  '[metadata]',
  '"checksum shared 2.0.0 (' + privateRegistry + ')" = "' + checksum + '"',
  '',
  '[[patch.unused]]',
  'name = "unused"',
  'version = "1.0.0"',
].join('\r\n');

test('Cargo uses the recorded root, exact package identities and legacy integrity', () => {
  const path = 'fixtures/Cargo.lock';
  assert.equal(detect(path, lock), 'cargo');
  const result = parse({ path, text: lock });
  assert.ok(!('error' in result));
  const privateId = 'pkg:cargo/shared@2.0.0?repository_url=' + encodeURIComponent(privateRegistry);
  assert.deepEqual(result.roots, ['pkg:cargo/example@1.0.0']);
  assert.deepEqual(result.edges, [
    { from: 'pkg:cargo/example@1.0.0', to: privateId },
    { from: privateId, to: 'pkg:cargo/leaf@0.1.0' },
  ]);
  assert.deepEqual(result.packages.map(({ id, source, direct, line, endLine }) => [id, source, direct, line, endLine]), [
    ['pkg:cargo/example@1.0.0', 'path', false, 2, 7],
    [privateId, 'registry', true, 9, 13],
    ['pkg:cargo/shared@2.0.0', 'registry', false, 15, 18],
    ['pkg:cargo/leaf@0.1.0', 'path', false, 20, 22],
  ]);
  assert.equal(result.packages[1]?.integrity, 'sha256:' + checksum);
  assert.deepEqual(result.losses, ['groups', 'licenses']);
});

test('Cargo leaves missing roots and ambiguous edges unresolved', () => {
  const result = parse({ path: 'Cargo.lock', text: [
    'version = 4',
    '[[package]]',
    "name = 'a'",
    'version = "1.0.0"',
    'dependencies = ["b"]',
    '[[package]]',
    'name = "b"',
    'version = "0.1.0"',
    '[[package]]',
    'name = "b"',
    'version = "0.2.0"',
  ].join('\n') });
  assert.ok(!('error' in result));
  assert.ok(result.packages.every(({ direct, groups }) => direct === 'unknown' && groups.length === 0));
  assert.deepEqual(result.edges, []);
  assert.deepEqual(result.roots, []);
  assert.deepEqual(result.losses, ['edges', 'roots', 'direct', 'groups', 'licenses']);
});

test('malformed Cargo records and hostile fields return an error value', () => {
  const path = 'Cargo.lock';
  for (const text of [
    '',
    'version = ["4"]',
    'version = 5\n[[package]]\nname = "a"\nversion = "0.1.0"',
    '[[package]]\nname = "a"\nname = "b"\nversion = "0.1.0"',
    '[[package]]\nname = "a"\nversion = "0.1.0"\ndependencies = ["b"',
    '[[package]]\nname = "a"\nversion = "0.1.0"\ndependencies = ["b" "c"]',
    '[[package]]\nname = "a"\nversion = "0.1.0"\ndependencies = ['.concat('['.repeat(32000)),
    '__proto__ = "invalid"',
  ]) assert.ok('error' in parse({ path, text }), text.slice(0, 80));
  assert.deepEqual(Object.prototype.hasOwnProperty.call(Object.prototype, 'name'), false);
});

const workspaceLock = [
  'version = 4',
  '[[package]]',
  'name = "app"',
  'version = "1.0.0"',
  'dependencies = ["trace 1.0.0", "trace 2.0.0", "log"]',
  '[[package]]',
  'name = "trace"',
  'version = "1.0.0"',
  'source = "' + registry + '"',
  '[[package]]',
  'name = "trace"',
  'version = "2.0.0"',
  'source = "' + registry + '"',
  '[[package]]',
  'name = "log"',
  'version = "0.1.0"',
  'source = "' + registry + '"',
  '[[package]]',
  'name = "vendor"',
  'version = "0.1.0"',
  'source = "' + registry + '"',
].join('\n');

test('a matched Cargo companion contributes aliases and native categories in workspace and target tables', () => {
  const graph = parse({ path: 'crate/Cargo.lock', text: workspaceLock, manifests: {
    'crate/Cargo.toml': [
      '[workspace]',
      'members = ["app"]',
      '[workspace.package]',
      'version = "1.0.0"',
      '[workspace.dependencies]',
      'tracer = { package = "trace", version = "=1.0.0" }',
    ].join('\n'),
    'crate/app/Cargo.toml': [
      '[package]',
      'name = "app"',
      'version.workspace = true',
      "description = '''",
      '[build-dependencies]',
      'vendor = "0.1"',
      "'''",
      '[target.\'cfg(unix)\'.dev-dependencies.tracer]',
      'workspace = true',
      '[build-dependencies.new-tracer]',
      'package = "trace"',
      'version = "=2.0.0"',
      '[dependencies]',
      'log = "0.1"',
    ].join('\n'),
  } });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.roots, ['pkg:cargo/app@1.0.0']);
  assert.deepEqual(graph.packages.map(({ name, version, direct, groups }) => [name, version, direct, groups]), [
    ['app', '1.0.0', false, []],
    ['trace', '1.0.0', true, ['dev-dependencies']],
    ['trace', '2.0.0', true, ['build-dependencies']],
    ['log', '0.1.0', true, ['dependencies']],
    ['vendor', '0.1.0', false, []],
  ]);
  assert.deepEqual(graph.losses, ['groups', 'licenses']);
});

test('Cargo distinguishes a known root from incomplete workspace membership', () => {
  const graph = parse({ path: 'Cargo.lock', text: workspaceLock, manifests: {
    'Cargo.toml': '[package]\nname = "app"\nversion = "1.0.0"\n[workspace]\nmembers = ["crates/*"]',
  } });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.roots, ['pkg:cargo/app@1.0.0']);
  assert.equal(graph.packages.find(({ name }) => name === 'vendor')?.direct, 'unknown');
  assert.deepEqual(graph.losses, ['roots', 'direct', 'groups', 'licenses']);
});

test('Cargo gives a git dependency its category only on the package locked from the declared repository', () => {
  const gitA = 'git+https://github.com/a/dep?rev=1#' + 'a'.repeat(40);
  const gitB = 'git+https://github.com/b/dep#' + 'b'.repeat(40);
  const lock = ['version = 4', '[[package]]', 'name = "app"', 'version = "1.0.0"',
    'dependencies = ["dep 0.1.0 (' + gitA + ')", "dep 0.2.0 (' + gitB + ')", "dep 0.3.0"]',
    ...[['0.1.0', gitA], ['0.2.0', gitB], ['0.3.0', registry]].flatMap(([version, source]) =>
      ['[[package]]', 'name = "dep"', 'version = "' + version + '"', 'source = "' + source + '"'])].join('\n');
  const graph = parse({ path: 'Cargo.lock', text: lock, manifests: {
    'Cargo.toml': '[package]\nname = "app"\nversion = "1.0.0"\n[dependencies]\ndep = { git = "https://github.com/a/dep", rev = "1" }',
  } });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.packages.map(({ name, version, groups }) => [name, version, groups]), [
    ['app', '1.0.0', []], ['dep', '0.1.0', ['dependencies']], ['dep', '0.2.0', []], ['dep', '0.3.0', []],
  ]);
});

test('Cargo reports roots as unknown when the companion manifest cannot be read', () => {
  const graph = parse({ path: 'Cargo.lock', text: workspaceLock, manifests: { 'Cargo.toml': '[package\nname = "app"' } });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.roots, []);
  assert.ok(graph.packages.every(({ direct, groups }) => direct === 'unknown' && groups.length === 0));
  assert.deepEqual(graph.losses, ['roots', 'direct', 'groups', 'licenses']);
});
