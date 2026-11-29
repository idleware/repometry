import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect, parse } from '../../main/ts/index.js';

const digest = 'c'.repeat(64);
const lock = [
  'PATH',
  '  remote: vendor/local_gem',
  '  specs:',
  '    local_gem (0.2.0)',
  '      engine (= 1.1.0)',
  '',
  'GIT',
  '  remote: https://example.test/team/plugin',
  '  revision: bbb',
  '  specs:',
  '    plugin (0.4.0)',
  '      platform_gem (~> 2.0)',
  '',
  'GEM',
  '  remote: https://rubygems.org/',
  '  specs:',
  '    engine (1.1.0)',
  '    platform_gem (2.1.0)',
  '    platform_gem (2.1.0-x86_64-linux)',
  '',
  'PLATFORMS',
  '  ruby',
  '  x86_64-linux',
  '',
  'DEPENDENCIES',
  '  local_gem!',
  '  plugin!',
  '  platform_gem',
  '',
  'CHECKSUMS',
  '  engine (1.1.0) sha256=' + digest,
  '  platform_gem (2.1.0-x86_64-linux) sha256=' + digest,
  '  local_gem (0.2.0)',
  '',
  'BUNDLED WITH',
  '   2.6.9',
].join('\r\n');

test('Bundler retains source kinds, platform variants, recorded digests and unambiguous edges', () => {
  const path = 'app/Gemfile.lock';
  assert.equal(detect(path, lock), 'bundler');
  const graph = parse({ path, text: lock });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.edges, [{ from: 'pkg:gem/local_gem@0.2.0', to: 'pkg:gem/engine@1.1.0' }]);
  assert.deepEqual(graph.packages.map(({ id, source, line, endLine, direct, integrity }) =>
    [id, source, line, endLine, direct, integrity]), [
    ['pkg:gem/local_gem@0.2.0', 'path', 4, 5, true, undefined],
    ['pkg:gem/plugin@0.4.0', 'git', 11, 12, true, undefined],
    ['pkg:gem/engine@1.1.0', 'registry', 17, 17, false, 'sha256:' + digest],
    ['pkg:gem/platform_gem@2.1.0', 'registry', 18, 18, true, undefined],
    ['pkg:gem/platform_gem@2.1.0?platform=x86_64-linux', 'registry', 19, 19, true, 'sha256:' + digest],
  ]);
  assert.deepEqual(graph.losses, ['edges', 'roots', 'groups', 'licenses']);
});

test('Bundler keeps literal Gemfile group names and only claims platform-independent declarations', () => {
  const path = 'app/Gemfile.lock';
  const manifest = [
    'source "https://rubygems.org"',
    'gem "local_gem", path: "vendor/local_gem"',
    'group :test, optional: true do',
    '  gem("plugin", groups: [',
    '    :nightly, :benchmark,',
    '  ])',
    'end',
    'platforms :ruby do',
    '  gem "platform_gem", group: :some_platform',
    'end',
  ].join('\n');
  const graph = parse({ path, text: lock, manifests: { 'app/Gemfile': manifest } });
  assert.ok(!('error' in graph));
  assert.deepEqual(graph.packages.map(({ groups }) => groups), [
    ['default'], ['benchmark', 'nightly', 'test'], [], [], [],
  ]);
  const dynamic = parse({ path, text: lock, manifests: {
    'app/Gemfile': manifest + '\neval_gemfile ENV.fetch("SECOND_GEMFILE")',
  } });
  assert.ok(!('error' in dynamic));
  assert.ok(dynamic.packages.every(({ groups }) => groups.length === 0));
  assert.ok(dynamic.losses.includes('groups'));
});

test('Bundler treats truncated source blocks and malformed records as errors', () => {
  const path = 'Gemfile.lock';
  for (const text of ['', 'GEM\n', 'GEM\n  specs:\n    invalid', 'GEM\n  specs:\n      orphan', lock + '\nGIT',
    lock.replace(digest, 'invalid'), lock.replace('    engine (1.1.0)', '    engine (1.1.0)\n    engine (1.1.0)')]) {
    assert.ok('error' in parse({ path, text }));
  }
});
