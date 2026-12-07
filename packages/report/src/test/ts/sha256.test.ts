import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { gzipText } from '../../main/ts/json/wire/inspection-pages.js';
import { sha256 } from '../../main/ts/json/wire/sha256.js';

test('the viewer computes SHA-256 as Node.js does, across block boundaries', () => {
  for (const length of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 100_003]) {
    const bytes = randomBytes(length);
    assert.equal(sha256(bytes), createHash('sha256').update(bytes).digest('hex'), `length ${length}`);
  }
  assert.equal(sha256(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('a report asset is hashed identically through the browser and portable implementations', async t => {
  const lines = Array.from({ length: 1_000 }, (_, i) => `src/file-${i}.ts`).join('\n');
  const bytes = gzipSync(lines);
  const digest = createHash('sha256').update(lines).digest('hex');
  const subtle = t.mock.method(globalThis.crypto.subtle, 'digest');
  assert.equal(await gzipText(bytes, digest), lines);
  assert.equal(subtle.mock.callCount(), 1);
  t.mock.getter(globalThis, 'crypto', () => ({}) as Crypto);
  assert.equal(await gzipText(bytes, digest), lines);
  assert.equal(await gzipText(bytes), lines);
  assert.equal(subtle.mock.callCount(), 1);
});
