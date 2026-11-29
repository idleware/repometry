import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lowestGrade } from '../../main/ts/model/quality-summary.js';

test('the lowest grade is the worst measured one, and missing grades are ignored', () => {
  assert.equal(lowestGrade(['A', 'B', 'A']), 'B');
  assert.equal(lowestGrade(['C', 'F', 'A', 'D']), 'F');
  assert.equal(lowestGrade(['A']), 'A');
  assert.equal(lowestGrade([null, 'C', undefined, 'B']), 'C');
});

test('the lowest grade is null when nothing is measured', () => {
  assert.equal(lowestGrade([]), null);
  assert.equal(lowestGrade([null, undefined, null]), null);
});
