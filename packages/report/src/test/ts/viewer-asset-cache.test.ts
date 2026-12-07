import assert from 'node:assert/strict';
import test from 'node:test';
import { textAsset, ViewerAssetCache } from '../../main/ts/html/app/viewer-asset-cache.js';

test('recent reads survive the entry limit and an oversized read leaves them in place', async () => {
  const cache = new ViewerAssetCache<string>(2, 200);
  const read = async () => textAsset('body');
  await cache.load('a', read);
  await cache.load('b', read);
  assert.equal(cache.get('a'), 'body');
  await cache.load('c', read);
  assert.equal(cache.get('b'), undefined);
  const large = 'x'.repeat(200);
  assert.equal(await cache.load('big', async () => textAsset(large)), large);
  assert.equal(cache.get('big'), undefined);
  assert.equal(cache.get('a'), 'body');
  assert.equal(cache.get('c'), 'body');
});

test('the total weight can evict an entry before the count limit', async () => {
  const cache = new ViewerAssetCache<string>(10, 200);
  const text = 'x'.repeat(20);
  const read = async () => textAsset(text);
  await cache.load('a', read);
  await cache.load('b', read);
  assert.equal(cache.get('a'), undefined);
  assert.equal(cache.get('b'), text);
});

test('an in-flight load is shared, and a missing asset can be retried', async () => {
  const cache = new ViewerAssetCache<string>(2, 200);
  const read = async () => null;
  const first = cache.load('missing', read);
  assert.equal(cache.load('missing', read), first);
  assert.equal(await first, null);
  assert.equal(await cache.load('missing', async () => textAsset('here')), 'here');

  const source = new ViewerAssetCache<string>(2, 200, true);
  await source.load('missing', read);
  assert.equal(await source.load('missing', async () => textAsset('here')), null);
});
