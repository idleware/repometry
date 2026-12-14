import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readTomlTable } from '../../main/ts/index.js';

const table = (body: string): ReadonlyMap<string, unknown> => readTomlTable('[t]\n' + body, 't')!;

test('TOML inline tables expand dotted keys into nested tables', () => {
  const inline = table('v = { a.b = 1x, a.c = "y", d = true }').get('v') as Map<string, unknown>;
  assert.deepEqual((inline.get('a') as Map<string, unknown>).get('b'), { raw: '1x' });
  assert.equal((inline.get('a') as Map<string, unknown>).get('c'), 'y');
  assert.equal(inline.get('d'), true);
});

test('TOML inline tables reject a dotted key that goes through a value that is not a table', () => {
  assert.throws(() => table('v = { a = 1, a.b = 2 }'), /Invalid TOML value/);
});

test('TOML inline tables reject a key written twice', () => {
  assert.throws(() => table('v = { a = 1, a = 2 }'), /Duplicate TOML key: a/);
});

test('TOML assignments without a value are errors', () => {
  for (const body of ['v =', 'v = # nothing', 'v = ,', 'v = [1, ', '= 1']) {
    assert.throws(() => table(body), Error, body);
  }
});

test('TOML assignments with trailing tokens after the value are errors', () => {
  assert.throws(() => table('v = "a" "b"'), /Invalid TOML value/);
});
