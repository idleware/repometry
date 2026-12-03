import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatPercent, lineCount, renderDiffCoverageTrend } from '@repometry/report/internal/html/app/viewer-pull-trend.js';
import type { PullReview } from '@repometry/report/internal/json/wire/pull-review-model.js';

/** A saved review of pull request `number`, made on the given day of November 2026, with its changed-line coverage. */
function review(number: number | null, dayOfMonth: number, diff: Partial<PullReview['diff']>): PullReview {
  return {
    schema: 'urn:repometry:schema:pull-review:1', number, generatedAt: `2026-11-${String(dayOfMonth).padStart(2, '0')}T10:00:00.000Z`,
    base: 'b'.repeat(40), mergeBase: 'm'.repeat(40), head: `${dayOfMonth}`.padEnd(40, 'f'),
    coverage: { base: null, head: null, delta: null, reason: 'reports-unavailable', gate: null },
    diff: { covered: 0, total: 0, percent: null, files: [], gaps: [], status: 'complete', excludedPaths: null, coverageInputDigest: null,
      uncovered: [], gate: null, ...diff } as PullReview['diff'],
    findings: { added: null, qualityCount: null, reason: null, gate: null },
  };
}

function render(records: readonly PullReview[]): HTMLElement {
  resetDom();
  const container = document.createElement('section');
  document.body.append(container);
  renderDiffCoverageTrend(container, records);
  return container;
}

const rows = (container: HTMLElement) => [...container.querySelectorAll('li.pull-trend-row')];

test('without saved reviews the trend says so under its heading', () => {
  const container = render([]);
  assert.equal(container.querySelector('h2')!.textContent, 'Changed-line coverage by pull request');
  assert.equal(container.querySelector('p.detail')!.textContent, 'No saved PR reviews.');
  assert.equal(container.querySelector('ol'), null);
});

test('each review is a row, newest first, with its number, date, coverage bar and covered lines', () => {
  const container = render([
    review(12, 3, { percent: 50, covered: 1000, total: 2000 }),
    review(15, 20, { percent: 87.5, covered: 7, total: 8 }),
    review(null, 10, { percent: 100, covered: 4, total: 4, status: 'partial' }),
  ]);
  assert.deepEqual([...container.querySelectorAll('.pull-trend-axis span')].map(node => node.textContent), ['0%', '25%', '50%', '75%', '100%']);
  assert.equal(container.querySelector('.pull-trend-axis')!.getAttribute('aria-hidden'), 'true');
  const list = rows(container);
  assert.deepEqual(list.map(row => row.querySelector('strong')!.textContent), ['#15', '10fffff', '#12']);
  const time = list[0]!.querySelector('time')!;
  assert.equal(time.getAttribute('datetime'), '2026-11-20T10:00:00.000Z');
  assert.match(time.textContent!, /2026/);
  const bar = list[0]!.querySelector<HTMLElement>('.pull-trend-bar')!;
  assert.equal(bar.style.inlineSize, '87.5%');
  assert.equal(bar.dataset.status, 'complete');
  assert.equal(list[0]!.querySelector('.pull-trend-result strong')!.textContent, formatPercent(87.5));
  assert.equal(list[0]!.querySelector('.pull-trend-result .detail')!.textContent, '7 / 8 lines');
  assert.equal(list[1]!.querySelector('.pull-trend-result .detail')!.textContent, 'Partial · 4 / 4 lines');
  assert.equal(list[2]!.querySelector('.pull-trend-result .detail')!.textContent, `${lineCount(1000)} / ${lineCount(2000)} lines`);
});

test('a review without changed-line coverage shows an empty track and why', () => {
  const container = render([
    review(1, 1, { status: 'partial' }),
    review(2, 2, { status: 'not-applicable' }),
    review(3, 3, { status: 'unavailable' }),
  ]);
  const list = rows(container);
  assert.deepEqual(list.map(row => row.querySelector('.pull-trend-result')!.textContent),
    ['Coverage unavailable', 'No measurable changes', 'Partial · Unmeasured']);
  assert.ok(list.every(row => row.querySelector('.pull-trend-track')!.classList.contains('pull-trend-empty')));
  assert.equal(container.querySelectorAll('.pull-trend-bar').length, 0);
});

test('only the twelve newest reviews are shown', () => {
  const container = render(Array.from({ length: 15 }, (_, index) => review(index + 1, index + 1, { percent: 80, covered: 8, total: 10 })));
  const list = rows(container);
  assert.equal(list.length, 12);
  assert.equal(list[0]!.querySelector('strong')!.textContent, '#15');
  assert.equal(list.at(-1)!.querySelector('strong')!.textContent, '#4');
});

test('percentages read from the 0 to 100 the review records', () => {
  assert.equal(formatPercent(null), 'Unavailable');
  assert.equal(formatPercent(50), new Intl.NumberFormat(undefined, { style: 'percent' }).format(0.5));
});
