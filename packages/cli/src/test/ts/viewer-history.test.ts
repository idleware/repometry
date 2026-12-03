import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Metrics } from '@repometry/report/internal/json/wire/file-metrics-model.js';
import type { PublicHistoryEntry } from '@repometry/report/internal/json/wire/public-history-model.js';
import type { MetricDescriptor } from '@repometry/report/internal/json/wire/summary-model.js';
import { createCommitPicker } from '@repometry/report/internal/html/app/viewer-commit-picker.js';
import { useCatalog } from '@repometry/report/internal/html/app/viewer-metrics.js';
import { aggregate } from '@repometry/report/internal/html/app/viewer-totals.js';
import { groups, isTrendView, windowOf } from '@repometry/report/internal/html/app/viewer-trend-data.js';

function entry(index: number, extra: Partial<PublicHistoryEntry> = {}): PublicHistoryEntry {
  const sha = index.toString(16).padStart(40, '0');
  return { sha, generatedAt: '2026-01-01T00:00:00.000Z', status: 'complete', files: 1, parsed: 1, lines: 1, functions: 1, maxComplexity: 1,
    lineCoverage: null, ...extra };
}

test('the commit picker shows the email only when the search found it, and folds tags past two', () => {
  resetDom();
  const slot = document.createElement('div');
  document.body.append(slot);
  const commits = [
    entry(1, { subject: 'Release', committedAt: '2026-01-02T10:00:00.000Z', author: { name: 'Ada', email: 'ada@lab.org' }, tags: ['v1', 'beta', 'rc'] }),
    entry(2, { subject: 'Start', committedAt: '2026-01-01T10:00:00.000Z', author: { name: 'Grace', email: 'grace@navy.mil' } }),
  ];
  createCommitPicker(slot, commits, () => undefined);
  const input = slot.querySelector<HTMLInputElement>('.commit-search')!;
  const search = (text: string) => {
    input.value = text;
    input.dispatchEvent(new Event('input'));
    return [...slot.querySelectorAll('[role="option"]')];
  };
  const [byEmail] = search('lab.org');
  assert.match(byEmail!.querySelector('.commit-meta')?.textContent ?? '', /^Ada <ada@lab\.org> · /);
  assert.equal(byEmail!.querySelector('.commit-meta mark')?.textContent, 'lab.org');
  const [byName] = search('ada');
  assert.match(byName!.querySelector('.commit-meta')?.textContent ?? '', /^Ada · /);
  const [byTag] = search('rc');
  assert.deepEqual([...byTag!.querySelectorAll('.commit-tag')].map(tag => tag.textContent), ['rc', 'v1', '+1'],
    'the tag the search found comes first');
  assert.equal(byTag!.querySelector<HTMLElement>('.commit-tag-more')?.title, 'beta');
  assert.equal(search('navy').length, 1);
});

test('a set of files totals its duplication and remediation time, and leaves out what none of them measured', () => {
  const file = (path: string, quality: Metrics['quality']): Metrics =>
    ({ path, lines: 10, functions: 1, complexity: null, lineCoverage: null, diagnosticCount: 0, quality });
  const totals = aggregate('src', [
    file('src/a.ts', { codeLines: 8, duplication: { duplicatedLines: 2, codeLines: 8 }, maintainability: { smells: 1, effortMinutes: 15 } }),
    file('src/b.ts', { codeLines: 4, maintainability: { smells: 2, effortMinutes: null } }),
    file('src/c.ts', { codeLines: 6, duplication: { duplicatedLines: 1, codeLines: 6 } }),
  ]);
  assert.deepEqual(totals.quality, {
    codeLines: 18, duplication: { duplicatedLines: 3, codeLines: 14 }, maintainability: { smells: 3, effortMinutes: 15 },
  });
  assert.equal(totals.complexity, null);
  assert.equal(totals.lineCoverage, null);
  assert.equal(aggregate('docs', [file('docs/a.md', undefined)]).quality, undefined);
});

test('a plugin\'s trend joins the group it names, or a group of its own', () => {
  useCatalog([
    { id: 'docs.pages/v1', label: 'Documentation pages', unit: 'count', scope: 'repository', aggregate: 'sum', better: 'higher', group: 'Docs' },
    { id: 'cov.mutation/v1', label: 'Mutation score', unit: 'ratio', scope: 'repository', aggregate: 'sum', better: 'higher', group: 'Coverage' },
  ] as MetricDescriptor[]);
  const listed = new Map(groups());
  assert.deepEqual(listed.get('Docs'), ['pages']);
  assert.deepEqual(listed.get('Coverage'), ['coverage', 'diff-coverage', 'mutation']);
  assert.deepEqual([...listed.keys()], ['Maintainability', 'Coverage', 'Security', 'Legal', 'Size', 'Docs']);
  assert.equal(isTrendView('pages'), true);
  useCatalog(undefined);
  assert.equal(isTrendView('pages'), false);
});

test('a period window centres on a commit outside it, and stays put while the picked commit is inside', () => {
  const reports = Array.from({ length: 100 }, (_, index) => entry(index + 1));
  const span = (selected: number) => {
    const shown = windowOf(reports, reports[selected]!, '30');
    return [reports.indexOf(shown.at(-1)!), reports.indexOf(shown[0]!)];
  };
  assert.deepEqual(span(10), [0, 29], 'the newest commits open first');
  assert.deepEqual(span(80), [65, 94], 'a commit far back centres the window');
  assert.deepEqual(span(70), [65, 94], 'a commit inside the window keeps it');
  assert.deepEqual(span(99), [70, 99], 'the window stops at the oldest commit');
  assert.equal(windowOf(reports, reports[50]!, 'all').length, 100);
});
