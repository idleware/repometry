import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectionColumns, inspectionColumnValues } from '../../main/ts/json/wire/inspection-columns.js';

test('columns preserve row order, tuple width, ragged arrays, nulls and absent properties', () => {
  const rows = [
    { values: [[1, 'a'], [2, 'b']], count: null },
    JSON.parse('{"__proto__":9}'),
    { values: [[3, 'c']], count: null },
    { values: [] },
  ];
  assert.deepEqual(inspectionColumnValues(JSON.parse(JSON.stringify(inspectionColumns(rows)))), rows);
  assert.throws(() => inspectionColumnValues([1, [[0, [1]], [0, [1, 2]]]]));
  assert.throws(() => inspectionColumnValues([2, [7], [0, []]]));
  assert.throws(() => inspectionColumnValues([4, [0, 0], [[0, [1]]]]));
});
