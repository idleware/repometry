import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GitBlobHistory } from '../../main/ts/api/git/blob-history.js';

test('a history read fetches new object IDs and reloads a known ID if it now needs its contents', async () => {
  const values = new Map([
    ['first', Buffer.from('one\ntwo\n')],
    ['inventory', Buffer.from('three\n')],
    ['binary', Buffer.from([0, 1, 2])],
  ]);
  const batches: string[][] = [];
  const read = async (ids: readonly string[]) => {
    batches.push([...ids]);
    return new Map(ids.map(id => [id, values.get(id)!]));
  };
  const history = new GitBlobHistory(32);
  const source = { id: 'first', estimatedBytes: 24, contents: true };
  const inventory = { id: 'inventory', estimatedBytes: 17, contents: false };
  await history.read([source, inventory], read);
  const files = await history.read([source, inventory, { id: 'binary', estimatedBytes: 16, contents: false }], read);
  assert.deepEqual(batches, [['first'], ['inventory'], ['binary']]);
  assert.deepEqual(files.get('first'), { lines: 2, bytes: values.get('first') });
  assert.deepEqual(files.get('inventory'), { lines: 1 });
  assert.deepEqual(files.get('binary'), { lines: null });

  const promoted = await history.read([source, { ...inventory, contents: true }], read);
  assert.deepEqual(batches.at(-1), ['inventory']);
  assert.deepEqual(promoted.get('inventory'), { lines: 1, bytes: values.get('inventory') });
  await history.read([source, { id: 'binary', estimatedBytes: 16, contents: false }], read);
  assert.deepEqual(batches.at(-1), ['binary'], 'objects absent from the last snapshot are discarded');
});

test('a history read can keep only the header and reuse a cache entry with full bytes', async () => {
  const bytes = Buffer.alloc(16_384, 0x61);
  let calls = 0;
  const read = async () => {
    calls++;
    return new Map([['source', bytes]]);
  };
  const history = new GitBlobHistory();
  const request = { id: 'source', estimatedBytes: bytes.length, contents: false };
  await history.read([request], read);
  const head = { ...request, head: true as const };
  const selected = await history.read([head], read);
  assert.deepEqual(selected.get('source'), { lines: 1, head: bytes.subarray(0, 8192) });
  await history.read([head], read);
  assert.equal(calls, 2);
  await history.read([{ ...request, contents: true }], read);
  const covered = await history.read([head], read);
  assert.deepEqual(covered.get('source'), selected.get('source'));
  assert.equal(calls, 3);
});

test('generated-source detection is decided once per object ID while consecutive snapshots hold it', async () => {
  const generated = Buffer.from(`${'x'.repeat(2048)}\n`);
  const plain = Buffer.from('let x = 1;\n');
  const read = async (ids: readonly string[]) => new Map(ids.map(id => [id, plain]));
  const history = new GitBlobHistory();
  await history.read([], read);
  assert.equal(history.isGenerated('bundle', generated), true);
  assert.equal(history.isGenerated('source', plain), false);
  await history.read([], read);
  // One object ID names one content, so a kept answer is not decided again from the bytes that come with it.
  assert.equal(history.isGenerated('bundle', plain), true, 'the next snapshot reuses the answer');
  assert.equal(history.isGenerated('changed', generated), true, 'a changed blob has a new ID and is decided from its bytes');
  await history.read([], read);
  await history.read([], read);
  assert.equal(history.isGenerated('bundle', plain), false, 'an ID absent from the last snapshot is decided again');
});

test('a binary probe runs once per object ID while consecutive snapshots hold it', async () => {
  const probes: string[] = [];
  const probe = (id: string, binary: boolean) => async () => {
    probes.push(id);
    return binary;
  };
  const history = new GitBlobHistory();
  const read = async () => new Map<string, Buffer>();
  assert.equal(await history.isBinary('image', probe('image', true)), true);
  await history.read([], read);
  assert.equal(await history.isBinary('image', probe('image', false)), true, 'the next snapshot reuses the probe');
  assert.equal(await history.isBinary('dump', probe('dump', false)), false, 'another ID is probed');
  assert.equal(history.isGenerated('image', Buffer.from('x')), false, 'binary and generated answers are kept apart');
  await history.read([], read);
  await history.read([], read);
  assert.equal(await history.isBinary('image', probe('image', false)), false, 'an ID absent from the last snapshot is probed again');
  assert.deepEqual(probes, ['image', 'dump', 'image']);
});

test('a snapshot copy is reused for the next snapshot only while it still holds the blob bytes', async () => {
  const history = new GitBlobHistory();
  const read = async () => new Map<string, Buffer>();
  const kept = Buffer.from('let x = 1;\n');
  await history.read([], read);
  const first = history.snapshotCopy('a.js', kept);
  assert.notEqual(first, kept, 'inspectors never receive the kept bytes');
  assert.deepEqual(first, kept);
  assert.notEqual(history.snapshotCopy('a.js', kept), first, 'two files of one snapshot never share a copy');
  const other = history.snapshotCopy('b.js', kept);

  await history.read([], read);
  assert.equal(history.snapshotCopy('a.js', kept), first, 'an unchanged copy is handed out again');
  other[0] = 0x21;
  const fresh = history.snapshotCopy('b.js', kept);
  assert.notEqual(fresh, other, 'a copy an inspector changed is replaced');
  assert.deepEqual(fresh, kept);
  const changed = Buffer.from('let x = 2;\n');
  assert.deepEqual(history.snapshotCopy('a.js', changed), changed, 'new bytes get a new copy');

  await history.read([], read);
  await history.read([], read);
  assert.notEqual(history.snapshotCopy('b.js', kept), fresh, 'a path absent from the last snapshot gets a new copy');
});
