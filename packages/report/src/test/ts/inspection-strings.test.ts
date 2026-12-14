import assert from 'node:assert/strict';
import { test } from 'node:test';
import { packJson } from '../../main/ts/json/wire/compact-json.js';
import { inspectionStringsRoute, readInspectionStrings, unpackInspectionJson } from '../../main/ts/json/wire/inspection-strings.js';

const stringsSchema = 'urn:repometry:schema:viewer-inspection-strings:1';
const sharedSchema = 'urn:repometry:schema:inspection-shared-json:1';
const route = 'details/strings-' + 'a'.repeat(64) + '.json';
const value = { path: 'src/a.ts', tags: ['x', 'src/a.ts'], count: 2 };

/** The packed value with every string at the listed positions moved to the shared dictionary. */
function shared(shift: (string | number)[] = [], overrides: object = {}) {
  const { strings, shapes, data } = packJson(value);
  return { schema: sharedSchema, sharedStrings: route, strings: [...strings, ...shift], shapes, data, ...overrides };
}

const load = (dictionary: readonly string[]) => async (path: string) => {
  assert.equal(path, route);
  return dictionary;
};

test('the shared string dictionary is read from its schema, as a list of distinct strings', () => {
  assert.deepEqual(readInspectionStrings(JSON.stringify({ schema: stringsSchema, strings: ['a', 'b', ''] })), ['a', 'b', '']);
  for (const bad of [
    'null', '{}', JSON.stringify({ schema: 'urn:other', strings: [] }), JSON.stringify({ schema: stringsSchema }),
    JSON.stringify({ schema: stringsSchema, strings: 'ab' }), JSON.stringify({ schema: stringsSchema, strings: ['a', 1] }),
    JSON.stringify({ schema: stringsSchema, strings: ['a', 'b', 'a'] }),
  ]) assert.throws(() => readInspectionStrings(bad), /Invalid shared inspection strings/, bad);
  assert.throws(() => readInspectionStrings('{'), SyntaxError);
});

test('the shared strings route accepts only a lowercase SHA-256 file under details', () => {
  assert.ok(inspectionStringsRoute.test(route));
  for (const bad of [route.replace('a', 'A'), route + 'x', 'x' + route, 'details/strings-' + 'a'.repeat(63) + '.json',
    'details/../strings-' + 'a'.repeat(64) + '.json']) assert.ok(!inspectionStringsRoute.test(bad), bad);
});

test('shared inspection JSON passes through when it is not shared and is unpacked when it is', async () => {
  const never = async (): Promise<readonly string[]> => assert.fail('no dictionary is needed');
  assert.deepEqual(await unpackInspectionJson({ plain: [1] }, never), { plain: [1] });
  assert.equal(await unpackInspectionJson(null, never), null);
  assert.deepEqual(await unpackInspectionJson(packJson(value), never), value);
  assert.deepEqual(await unpackInspectionJson(shared(), load([])), value);
});

test('a shared inspection string reference takes its text from the dictionary', async () => {
  const { strings } = packJson(value);
  const packed = shared();
  // Replace the first own string with a reference to the second dictionary entry.
  const referenced = { ...packed, strings: [1, ...strings.slice(1)] };
  assert.deepEqual(await unpackInspectionJson(referenced, load(['unused', strings[0]!])), value);
});

test('shared inspection JSON with a bad dictionary route, string list or string reference is rejected', async () => {
  for (const bad of [
    shared([], { sharedStrings: 'details/strings-x.json' }), shared([], { sharedStrings: 7 }), shared([], { strings: 'a' }),
    shared([], { sharedStrings: undefined }),
  ]) await assert.rejects(unpackInspectionJson(bad, load([])), /Invalid shared inspection JSON/);
  for (const reference of [-1, 2, 0.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
    await assert.rejects(unpackInspectionJson(shared([reference]), load(['a', 'b'])), /Invalid shared inspection string reference/,
      String(reference));
  }
});
