import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineProgress, timed } from '@repometry/core/internal/model/progress.js';

test('a quick phase says nothing; a slow one is shown, with a count at most once per interval', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const lines: string[] = [];
  const progress = lineProgress(line => lines.push(line), { delay: 3000, interval: 5000 });
  progress.phase('Reading the files.');
  t.mock.timers.tick(500);
  progress.phase('Inspecting 12,000 files.');
  t.mock.timers.tick(3000);
  assert.deepEqual(lines, ['[0:03] Inspecting 12,000 files.']);
  progress.step(100, 12_000, 'files inspected');
  t.mock.timers.tick(2500);
  progress.step(4000, 12_000, 'files inspected');
  t.mock.timers.tick(100);
  progress.step(5000, 12_000, 'files inspected');
  progress.step(12_000, 12_000, 'files inspected');
  progress.phase('Saving the inspection.');
  t.mock.timers.tick(100);
  assert.deepEqual(lines, ['[0:03] Inspecting 12,000 files.', '[0:06] 4,000 of 12,000 files inspected.']);
});

test('a count in a phase too quick to be shown first shows the phase', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const lines: string[] = [];
  const progress = lineProgress(line => lines.push(line), { delay: 10_000, interval: 5000 });
  progress.phase('Reading 50,000 inspections.');
  t.mock.timers.tick(6000);
  progress.step(9000, 50_000, 'inspections read');
  assert.deepEqual(lines, ['[0:06] Reading 50,000 inspections.', '[0:06] 9,000 of 50,000 inspections read.']);
});

test('the digest sums repeated phases in first-seen order and adds the times of workers', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const lines: string[] = [];
  const progress = lineProgress(line => lines.push(line));
  progress.phase('Reading the files.', 'reading the files');
  t.mock.timers.tick(3100);
  progress.phase('Inspecting 5 files.', 'inspecting');
  t.mock.timers.tick(112_000);
  progress.phase('Saving the inspection.', 'saving');
  t.mock.timers.tick(9400);
  progress.phase('Inspecting 5 files.', 'inspecting');
  t.mock.timers.tick(1000);
  progress.add({ inspecting: 2000, 'comparing duplicates': 500 });
  progress.digest();
  assert.equal(lines.at(-1), 'Done in 2:05. Reading the files 3.1 s, inspecting 1:55, saving 9.4 s, comparing duplicates 0.5 s.');
});

test('a range digest has the wall time, the pace and the time across workers', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const lines: string[] = [];
  const progress = lineProgress(line => lines.push(line));
  t.mock.timers.tick(60_000);
  progress.add({ inspecting: 90_000 });
  progress.add({ inspecting: 30_000, saving: 6000 });
  progress.digest({ commits: 100, summed: true });
  assert.deepEqual(lines, ['Done in 1:00, 100 commits, 100 per minute. Across workers: inspecting 2:00, saving 6.0 s.']);
});

test('a quick command says nothing, and a hours-long clock grows an hour field', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const lines: string[] = [];
  const quick = lineProgress(line => lines.push(line));
  quick.phase('Reading the files.', 'reading the files');
  t.mock.timers.tick(2900);
  quick.digest();
  assert.equal(lines.length, 0);
  const long = lineProgress(line => lines.push(line));
  long.phase('Inspecting 1 files.', 'inspecting');
  t.mock.timers.tick(3_725_000);
  long.step(1, 2, 'files inspected');
  assert.equal(lines.at(-1), '[1:02:05] 1 of 2 files inspected.');
});

test('a command that never reported progress says nothing even when slow', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const lines: string[] = [];
  const progress = lineProgress(line => lines.push(line));
  t.mock.timers.tick(10_000);
  progress.digest();
  assert.deepEqual(lines, []);
});

test('a failing command says how long it ran before it failed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const lines: string[] = [];
  const progress = lineProgress(line => lines.push(line));
  await assert.rejects(timed(progress, async () => {
    progress.phase('Inspecting 3 files.', 'inspecting');
    t.mock.timers.tick(41_000);
    throw new Error('boom');
  }), /boom/);
  assert.equal(lines.at(-1), 'Failed after 0:41. Inspecting 41.0 s.');
});
