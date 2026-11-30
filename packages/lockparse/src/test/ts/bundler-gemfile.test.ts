import assert from 'node:assert/strict';
import { test } from 'node:test';
import { literalGemGroups } from '../../main/ts/formats/bundler-gemfile.js';

function groups(text: string): [string, string[]][] {
  return [...literalGemGroups(text)].map(([name, labels]) => [name, [...labels]]);
}

function nested(depth: number, body: string): string {
  return [...Array.from({ length: depth }, () => 'group :a do'), body, ...Array.from({ length: depth }, () => 'end')].join('\n');
}

test('Gemfile statements without groups fall back to the default group', () => {
  assert.deepEqual(groups([
    '# frozen_string_literal: true',
    'source "https://rubygems.org"',
    'ruby "3.3.0"',
    'gemspec',
    '',
    '\tgem "rails" # trailing comment',
    "gem 'pg', '~> 1.5', require: false",
    'gem :symbolic',
    'gem "net-http.x_y", nil, true, false',
  ].join('\r\n')), [['rails', ['default']], ['pg', ['default']], ['symbolic', ['default']], ['net-http.x_y', ['default']]]);
  assert.deepEqual(groups(''), []);
});

test('Gemfile group blocks and options combine their literal labels', () => {
  assert.deepEqual(groups([
    'group :development, "test" do',
    '  gem "rspec"',
    '  group :ci? do',
    '    gem "x", group: :extra',
    '  end',
    'end',
    'gem "x"',
    'gem "y", groups: [:a, "b",]',
    'gem "z", groups: false, group: :late',
    'gem "w", group: nil',
    'gem "v", group: []',
    'gem "u", group: "first", groups: [:second]',
  ].join('\n')), [
    ['rspec', ['development', 'test']],
    ['x', ['development', 'test', 'ci?', 'extra', 'default']],
    ['y', ['a', 'b']],
    ['z', ['late']],
    ['w', ['default']],
    ['v', ['default']],
    ['u', ['second']],
  ]);
});

test('Gemfile source, git and path blocks keep the default group', () => {
  assert.deepEqual(groups([
    'source "https://gems.example.test" do',
    '  gem "a"',
    'end',
    'git "https://example.test/repo.git", branch: "main" do',
    '  gem "b"',
    'end',
    'path "vendor" do',
    '  gem "c"',
    'end',
  ].join('\n')), [['a', ['default']], ['b', ['default']], ['c', ['default']]]);
});

test('Gemfile platform declarations are skipped but still validated', () => {
  assert.deepEqual(groups([
    'platforms :ruby do',
    '  group :test do',
    '    gem "a"',
    '  end',
    'end',
    'platform :jruby do',
    '  gem "b"',
    'end',
    'gem "c", platform: :mri',
    'gem "d", platforms: [:mri, :windows]',
    'gem "e"',
  ].join('\n')), [['e', ['default']]]);
  assert.throws(() => literalGemGroups('platforms :ruby do\n  gem "bad name"\nend'), /nonliteral declarations/);
});

test('Gemfile statements continue across commas and open collections', () => {
  assert.deepEqual(groups([
    'gem "a",',
    '  group: :test',
    'gem(',
    '  "b",',
    ')',
    'gem("c", groups: [',
    '  :one,',
    '  :two',
    '])',
    'gem "d", git: "https://example.test/d#readme", ref: \'#{literal}\'',
  ].join('\n')), [['a', ['test']], ['b', ['default']], ['c', ['one', 'two']], ['d', ['default']]]);
});

test('Gemfile nesting is bounded at 64 blocks and 64 collections', () => {
  assert.deepEqual(groups(nested(64, 'gem "deep"')), [['deep', ['a']]]);
  assert.throws(() => literalGemGroups(nested(65, 'gem "deep"')), /nonliteral declarations/);
  const brackets = (depth: number) => 'gem "x", group: ' + '['.repeat(depth) + ']'.repeat(depth);
  assert.throws(() => literalGemGroups(brackets(64)), /nonliteral declarations/);
  assert.throws(() => literalGemGroups(brackets(65)), /nonliteral declarations/);
});

test('Gemfile code that needs evaluation is rejected', () => {
  for (const text of [
    'eval_gemfile "other"',
    'gem name',
    'gem "bad name!"',
    'gem',
    'gem 1',
    'gem "x" + "y"',
    'gem "x" "y"',
    'gem "x", group:',
    'gem "x", group: true',
    'gem "x", group: ""',
    'gem "x", groups: nil, group: ""',
    'gem "x", groups: false, group: false',
    'gem "x", group: ::a',
    'gem "x", group: [:a :b]',
    'gem "x", group: [,]',
    'gem "x", group: [:a,,]',
    'gem "x", group: [[:a]]',
    'gem "x", group: [true]',
    'gem "x", group: [:a',
    'gem "x",',
    'gem("x"',
    'gem("x"]',
    'gem "x")',
    'gem("x") )',
    'gem ("x"), "y"',
    'gem ("x"), ("y")',
    'gem "x',
    'gem "#{name}"',
    'gem "#@name"',
    'gem "#$name"',
    'gem ","\ngem "y"',
    '"x"',
    ':x',
    '(gem "x")',
    'end',
    'end end',
    'group :a do',
    'group :a do\ngem "x"',
    'group "" do\nend',
    'group :a do |x|\nend',
    'gem "x" do\nend',
    'unknown do\nend',
    'source "https://rubygems.org", "extra" do\nend\nend',
  ]) {
    assert.throws(() => literalGemGroups(text), /^Error: Gemfile uses nonliteral declarations$/, text);
  }
});
