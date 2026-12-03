import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Finding } from '@repometry/core/internal/model/finding.js';
import { codeQuality } from '../../main/ts/json/projections/code-quality.js';

const finding: Finding = {
  tool: 'maintainability', rule: 'complexity', level: 'medium', category: 'structure',
  path: 'src/quality.js', line: 12, anchor: 'tryParse', message: 'Complexity is 14.',
};

test('Code Quality exports complete findings with a stable fingerprint across edits', () => {
  const [before] = codeQuality([finding]);
  const [after] = codeQuality([{ ...finding, line: 20, message: 'Complexity is 16.' }]);
  assert.deepEqual(before, {
    description: 'Complexity is 14.', check_name: 'maintainability/complexity', severity: 'major',
    fingerprint: before?.fingerprint, location: { path: 'src/quality.js', lines: { begin: 12 } },
  });
  assert.match(before?.fingerprint ?? '', /^[a-f0-9]{64}$/);
  assert.equal(after?.fingerprint, before?.fingerprint);
  assert.equal(after?.location.lines.begin, 20);
});

test('Code Quality keeps repeated matches distinct and excludes invalid or absent locations', () => {
  const repeated = codeQuality([finding, { ...finding, line: 14, level: 'critical' }]);
  assert.equal(repeated.length, 2);
  assert.notEqual(repeated[0]?.fingerprint, repeated[1]?.fingerprint);
  assert.equal(repeated[1]?.severity, 'blocker');
  assert.deepEqual(codeQuality([
    { ...finding, path: '../outside.js' }, { ...finding, path: './file.js' },
    { ...finding, path: undefined }, { ...finding, line: 0 }, { ...finding, line: undefined },
  ]), []);
});
