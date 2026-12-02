import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineProgress } from '@repometry/core/internal/model/progress.js';

test('a quick phase says nothing; a slow one is shown, with a count at most once per interval', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const lines: string[] = [];
  const progress = lineProgress(line => lines.push(line), { delay: 3000, interval: 5000 });
  progress.phase('Reading the files.');
  t.mock.timers.tick(500);
  progress.phase('Inspecting 12,000 files.');
  t.mock.timers.tick(3000);
  assert.deepEqual(lines, ['Inspecting 12,000 files.']);
  progress.step(100, 12_000, 'files inspected');
  t.mock.timers.tick(2500);
  progress.step(4000, 12_000, 'files inspected');
  t.mock.timers.tick(100);
  progress.step(5000, 12_000, 'files inspected');
  progress.step(12_000, 12_000, 'files inspected');
  progress.phase('Saving the inspection.');
  t.mock.timers.tick(100);
  assert.deepEqual(lines, ['Inspecting 12,000 files.', '4,000 of 12,000 files inspected.']);
});

test('a count in a phase too quick to be shown first shows the phase', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const lines: string[] = [];
  const progress = lineProgress(line => lines.push(line), { delay: 10_000, interval: 5000 });
  progress.phase('Reading 50,000 inspections.');
  t.mock.timers.tick(6000);
  progress.step(9000, 50_000, 'inspections read');
  assert.deepEqual(lines, ['Reading 50,000 inspections.', '9,000 of 50,000 inspections read.']);
});
