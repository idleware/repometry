import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useCatalog } from '@repometry/report/internal/html/app/viewer-metrics.js';
import type { TrendData } from '@repometry/report/internal/html/app/viewer-trend-data.js';
import { debtChanges, plantFlags, previousOf, seriesPoints, signedDuration, tickUnit, trendLegend }
  from '@repometry/report/internal/html/app/viewer-trend-points.js';
import { companions, profileLines, renderSeries } from '@repometry/report/internal/html/app/viewer-trend-series.js';
import type { InspectionContext } from '@repometry/report/internal/json/wire/inspection-context-model.js';
import type { QualitySummary } from '@repometry/report/internal/json/wire/domain-types.js';
import type { PublicHistoryEntry } from '@repometry/report/internal/json/wire/public-history-model.js';

useCatalog([]);

const day = 86_400_000;
const start = Date.UTC(2026, 0, 5, 12);
const sha = (index: number) => index.toString(16).padStart(2, '0').repeat(20);

/** An inspection `age` days before the newest of `total`, its line coverage `covered` of 100 lines. */
function entry(index: number, covered: number | null, extra: Partial<PublicHistoryEntry> = {}): PublicHistoryEntry {
  const at = new Date(start - index * day).toISOString();
  return { sha: sha(index), generatedAt: at, committedAt: at, subject: `Change ${index}`, status: 'complete', files: 10, parsed: 10,
    lines: 1000, functions: 40, maxComplexity: 6, lineCoverage: covered === null ? null : { covered, total: 100 }, ...extra };
}

function maintainability(effortMinutes: number | null, smells = 3): QualitySummary {
  return { codeLines: 800, comments: 50, classes: 4, cognitiveComplexity: 20, duplication: null,
    maintainability: effortMinutes === null ? null : { smells, effortMinutes, debtRatio: 0.02, grade: 'A' } };
}

const context = (boundary: InspectionContext['boundary']): InspectionContext => ({ exclusions: null, boundary });

/** Newest first, as the history lists them. */
function trend(reports: PublicHistoryEntry[], quality: Record<string, QualitySummary> = {},
  contexts: Record<string, InspectionContext> | null = null): TrendData {
  return { reports, quality, context: contexts, compact: false, link: (commit, view) => `#/trends/${commit.slice(0, 7)}/${view ?? ''}` };
}

/** A share as the viewer writes it in this locale. */
const percent = (value: number) => new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(value);
const link = (commit: string) => `#/c/${commit.slice(0, 7)}`;
const oldestFirst = (data: TrendData) => [...data.reports].reverse();

function view(data: TrendData, metric: Parameters<typeof renderSeries>[0]['metric'], selected = data.reports[0]!.sha) {
  const chart = document.createElement('div');
  const key = document.createElement('p');
  const note = document.createElement('p');
  document.body.append(chart, key, note);
  return { chart, key, note, data, shown: oldestFirst(data), metric, selected, link };
}

const keyItems = (key: HTMLElement) => [...key.querySelectorAll('button')].map(button =>
  `${button.textContent}:${button.getAttribute('aria-pressed')}${button.disabled ? ':disabled' : ''}`);

test('a broken remembered choice shows both lines, and the card names the companion too', () => {
  resetDom();
  localStorage.setItem('repometry.hidden-series', '{not json');
  const data = trend([entry(0, 80), entry(1, 75), entry(2, 70)]);
  const target = view(data, 'coverage');
  assert.equal(renderSeries(target, { compact: true }), true);
  assert.equal(target.chart.querySelectorAll('path.tc-line-secondary').length, 1);
  assert.deepEqual(keyItems(target.key), ['Line coverage:true', 'Uncovered lines:true']);
  assert.equal(target.key.hidden, false);
  assert.equal(target.note.hidden, true);
  // The newest commit is selected: its value is labelled, and its card lists the uncovered lines first.
  assert.equal(target.chart.querySelector('text.tc-value-current')!.textContent, percent(0.8));
  target.chart.querySelector('svg')!.dispatchEvent(new FocusEvent('focus'));
  const notes = [...target.chart.querySelectorAll('.tc-tip-note')].map(node => node.textContent);
  assert.deepEqual(notes, ['Uncovered lines: 20']);
});

test('switching a line off in the key keeps the other, which cannot be switched off, and the choice is remembered', () => {
  resetDom();
  const data = trend([entry(0, 80), entry(1, 75), entry(2, 70)]);
  const target = view(data, 'coverage');
  renderSeries(target, { compact: false });
  target.key.querySelector<HTMLButtonElement>('.trend-key-main')!.click();
  assert.deepEqual(keyItems(target.key), ['Line coverage:false', 'Uncovered lines:true:disabled']);
  assert.equal(document.activeElement, target.key.querySelector('.trend-key-main'));
  assert.ok(target.chart.classList.contains('chart-companion-only'));
  assert.equal(target.chart.querySelectorAll('path.tc-line-secondary').length, 0);
  // The companion now takes the left scale on its own: 30 uncovered lines at the oldest commit, 20 at the newest.
  assert.equal(target.chart.querySelector('text.tc-value-current')!.textContent, '20');
  assert.deepEqual(JSON.parse(localStorage.getItem('repometry.hidden-series')!), ['coverage']);
  // Another chart of the same series opens with the same choice.
  const again = view(data, 'coverage');
  renderSeries(again, { compact: false });
  assert.deepEqual(keyItems(again.key), ['Line coverage:false', 'Uncovered lines:true:disabled']);
  again.key.querySelector<HTMLButtonElement>('.trend-key-main')!.click();
  assert.deepEqual(keyItems(again.key), ['Line coverage:true', 'Uncovered lines:true']);
  assert.equal(again.chart.classList.contains('chart-companion-only'), false);
  assert.deepEqual(JSON.parse(localStorage.getItem('repometry.hidden-series')!), []);
  // The companion can go too, leaving the main line alone.
  again.key.querySelector<HTMLButtonElement>('.trend-key-second')!.click();
  assert.deepEqual(keyItems(again.key), ['Line coverage:true:disabled', 'Uncovered lines:false']);
  assert.equal(document.activeElement, again.key.querySelector('.trend-key-second'));
  again.key.querySelector<HTMLButtonElement>('.trend-key-second')!.click();
  assert.deepEqual(keyItems(again.key), ['Line coverage:true', 'Uncovered lines:true']);
});

test('a companion measured fewer than twice gets no line and no key', () => {
  resetDom();
  // Debt ratio pairs with remediation time, which only the newest inspection measured.
  const reports = [entry(0, 80), entry(1, 75), entry(2, 70)];
  const quality = { [sha(0)]: maintainability(30) };
  assert.equal(companions.debt, 'effort');
  const debt = view(trend(reports, quality), 'debt');
  assert.equal(renderSeries(debt, { compact: false }), true);
  assert.equal(debt.key.hidden, true);
  assert.equal(debt.key.children.length, 0);
  assert.equal(debt.chart.querySelectorAll('path.tc-line-secondary').length, 0);
});

/** Code lines of 800, with all lines and commit counts where given, newest first. */
function codeLines(extras: readonly Partial<PublicHistoryEntry>[]) {
  const reports = extras.map((extra, index) => entry(index, null, extra));
  return view(trend(reports, Object.fromEntries(reports.map(report => [report.sha, maintainability(null)]))), 'code-lines');
}

const lineClasses = (chart: HTMLElement) => [...chart.querySelectorAll('path.tc-line')].map(path => path.getAttribute('class'));
const leftTicks = (chart: HTMLElement) => [...chart.querySelectorAll('text.tc-tick:not(.tc-tick-secondary)')].map(node => node.textContent);

test('code lines draw all lines on their scale and commits on a scale of their own, drawn over the inspections that recorded them', () => {
  resetDom();
  assert.equal(companions['code-lines'], 'commits');
  // The oldest inspection was saved before all lines were recorded.
  const target = codeLines([{ allLines: 5000, commitCount: 30 }, { allLines: 4800, commitCount: 25 }, { commitCount: 20 }]);
  assert.equal(renderSeries(target, { compact: false }), true);
  assert.deepEqual(keyItems(target.key), ['Code lines:true', 'All lines:true', 'Commits:true']);
  assert.deepEqual([...target.key.children].map(item => item.className.split(' ').at(-1)), ['trend-key-main', 'trend-key-shared', 'trend-key-second']);
  assert.deepEqual(lineClasses(target.chart), ['tc-line tc-line-secondary', 'tc-line tc-line-shared', 'tc-line']);
  assert.ok(Number(leftTicks(target.chart).at(-1)!.replace(/\D/g, '')) >= 5000);
  assert.ok(target.chart.querySelectorAll('text.tc-tick-secondary').length > 0);
  // The all lines begin at the second inspection, the first that recorded them; commits at the first.
  const xs = [...target.chart.querySelectorAll<SVGPathElement>('path.tc-line')].map(path => Number(/^M([\d.]+)/.exec(path.getAttribute('d')!)![1]));
  assert.ok(xs[1]! > xs[0]! && xs[0] === xs[2], xs.join());
  target.chart.querySelector('svg')!.dispatchEvent(new FocusEvent('focus'));
  assert.deepEqual([...target.chart.querySelectorAll('.tc-tip-note')].map(node => node.textContent),
    [`All lines: ${(5000).toLocaleString()}`, 'Commits: 30']);
});

test('each of the three lines switches on its own, the last one left stays, and a scale goes with its line', () => {
  resetDom();
  const target = codeLines([{ allLines: 5000, commitCount: 30 }, { allLines: 4800, commitCount: 25 }, { allLines: 4700, commitCount: 20 }]);
  renderSeries(target, { compact: false });
  const click = (kind: string) => target.key.querySelector<HTMLButtonElement>(`.trend-key-${kind}`)!.click();
  // Without all lines the left scale fits code lines alone; commits keep their scale.
  click('shared');
  assert.deepEqual(keyItems(target.key), ['Code lines:true', 'All lines:false', 'Commits:true']);
  assert.equal(document.activeElement, target.key.querySelector('.trend-key-shared'));
  assert.deepEqual(lineClasses(target.chart), ['tc-line tc-line-secondary', 'tc-line']);
  assert.ok(leftTicks(target.chart).every(tick => Number(tick!.replace(/\D/g, '')) < 5000), leftTicks(target.chart).join());
  assert.ok(target.chart.querySelectorAll('text.tc-tick-secondary').length > 0);
  // Without commits the right scale goes too.
  click('second');
  assert.deepEqual(keyItems(target.key), ['Code lines:true:disabled', 'All lines:false', 'Commits:false']);
  assert.deepEqual(lineClasses(target.chart), ['tc-line']);
  assert.equal(target.chart.querySelectorAll('text.tc-tick-secondary').length, 0);
  // All lines take the left scale in their own tone once code lines are off; commits keep theirs.
  click('shared');
  click('second');
  click('main');
  assert.deepEqual(keyItems(target.key), ['Code lines:false', 'All lines:true', 'Commits:true']);
  assert.ok(target.chart.classList.contains('chart-shared-only'));
  assert.equal(target.chart.classList.contains('chart-companion-only'), false);
  assert.deepEqual(lineClasses(target.chart), ['tc-line tc-line-secondary', 'tc-line']);
  assert.equal(target.chart.querySelector('text.tc-value-current')!.textContent, (5000).toLocaleString());
  assert.ok(target.chart.querySelectorAll('text.tc-tick-secondary').length > 0);
  // Commits alone take the left scale in the companion grey.
  click('shared');
  assert.deepEqual(keyItems(target.key), ['Code lines:false', 'All lines:false', 'Commits:true:disabled']);
  assert.ok(target.chart.classList.contains('chart-companion-only'));
  assert.equal(target.chart.classList.contains('chart-shared-only'), false);
  assert.equal(target.chart.querySelector('text.tc-value-current')!.textContent, '30');
  assert.equal(target.chart.querySelectorAll('text.tc-tick-secondary').length, 0);
  assert.deepEqual(JSON.parse(localStorage.getItem('repometry.hidden-series')!).sort(), ['all-lines', 'code-lines']);
  // Another chart of the series opens with the same choice.
  const again = codeLines([{ allLines: 5000, commitCount: 30 }, { allLines: 4800, commitCount: 25 }]);
  renderSeries(again, { compact: false });
  assert.deepEqual(keyItems(again.key), ['Code lines:false', 'All lines:false', 'Commits:true:disabled']);
  again.key.querySelector<HTMLButtonElement>('.trend-key-main')!.click();
  again.key.querySelector<HTMLButtonElement>('.trend-key-shared')!.click();
  assert.deepEqual(keyItems(again.key), ['Code lines:true', 'All lines:true', 'Commits:true']);
});

test('code lines draw only the companions the shown inspections recorded, each on its own scale rule', () => {
  resetDom();
  const commitsOnly = codeLines([{ commitCount: 30 }, { commitCount: 25 }, {}]);
  assert.equal(renderSeries(commitsOnly, { compact: false }), true);
  assert.deepEqual(keyItems(commitsOnly.key), ['Code lines:true', 'Commits:true']);
  assert.deepEqual(lineClasses(commitsOnly.chart), ['tc-line tc-line-secondary', 'tc-line']);
  assert.ok(commitsOnly.chart.querySelectorAll('text.tc-tick-secondary').length > 0);
  const allOnly = codeLines([{ allLines: 5000 }, { allLines: 4800 }, {}]);
  renderSeries(allOnly, { compact: false });
  assert.deepEqual(keyItems(allOnly.key), ['Code lines:true', 'All lines:true']);
  assert.deepEqual(lineClasses(allOnly.chart), ['tc-line tc-line-shared', 'tc-line']);
  assert.equal(allOnly.chart.querySelectorAll('text.tc-tick-secondary').length, 0);
  const neither = codeLines([{ commitCount: 30 }, {}, {}]);
  renderSeries(neither, { compact: false });
  assert.equal(neither.key.hidden, true);
  assert.equal(neither.key.children.length, 0);
  assert.deepEqual(lineClasses(neither.chart), ['tc-line']);
  assert.equal(neither.chart.querySelectorAll('text.tc-tick-secondary').length, 0);
});

test('a series nothing measured draws nothing and hides its key', () => {
  resetDom();
  const target = view(trend([entry(0, null), entry(1, null)]), 'coverage');
  target.chart.append('old chart');
  assert.equal(renderSeries(target, { compact: false }), false);
  assert.equal(target.chart.childNodes.length, 0);
  assert.equal(target.key.hidden, true);
});

test('a series with only its companion measured says so, and the key can switch to the companion', () => {
  resetDom();
  // Code lines pair with all lines and commit counts; no inspection measured code lines.
  const reports = [entry(0, null, { allLines: 30, commitCount: 9 }), entry(1, null, { allLines: 25, commitCount: 8 }),
    entry(2, null, { allLines: 20, commitCount: 7 })];
  const target = view(trend(reports), 'code-lines');
  assert.equal(renderSeries(target, { compact: false, height: 150, labelCurrent: false }), true);
  assert.equal(target.chart.querySelector('.empty')!.textContent, 'No measurements for this series in the shown inspections.');
  assert.deepEqual(keyItems(target.key), ['Code lines:true', 'All lines:true', 'Commits:true']);
  target.key.querySelector<HTMLButtonElement>('.trend-key-main')!.click();
  assert.equal(target.chart.querySelector('svg')!.getAttribute('height'), '150');
  assert.deepEqual(lineClasses(target.chart), ['tc-line tc-line-secondary', 'tc-line']);
  target.key.querySelector<HTMLButtonElement>('.trend-key-main')!.click();
});

test('profile changes get a key entry that draws their dashed lines, remembered for both tabs', () => {
  resetDom();
  const reports = [entry(0, 80), entry(1, 75), entry(2, 70, { status: 'partial' }), entry(3, 72)];
  const contexts = { [sha(1)]: context('changed'), [sha(2)]: context('unavailable') };
  const covered = view(trend(reports, {}, contexts), 'coverage');
  renderSeries(covered, { compact: false });
  assert.equal(profileLines(), false);
  assert.deepEqual(keyItems(covered.key), ['Line coverage:true', 'Uncovered lines:true', 'Profile changes:false']);
  assert.equal(covered.note.textContent, 'Dashed dots mark partial inspections.');
  assert.equal(covered.chart.querySelectorAll('[class^="tc-profile"]').length, 0);
  covered.key.querySelector<HTMLButtonElement>('.trend-key-profile')!.click();
  assert.equal(profileLines(), true);
  assert.equal(localStorage.getItem('repometry.profile-lines'), 'on');
  assert.deepEqual(keyItems(covered.key), ['Line coverage:true', 'Uncovered lines:true', 'Profile changes:true']);
  assert.equal(document.activeElement, covered.key.querySelector('.trend-key-profile'));
  assert.equal(covered.chart.querySelectorAll('line.tc-profile-changed').length, 1);
  assert.equal(covered.chart.querySelectorAll('line.tc-profile-unavailable').length, 1);
  assert.equal(covered.note.textContent,
    'Dashed dots mark partial inspections. Dashed lines mark profile changes. Dotted lines mark missing profile information.');
  covered.key.querySelector<HTMLButtonElement>('.trend-key-profile')!.click();
  assert.equal(profileLines(), false);
  assert.equal(covered.chart.querySelectorAll('[class^="tc-profile"]').length, 0);
});

test('a series without a companion shows its key only for profile changes', () => {
  resetDom();
  const reports = [entry(0, 80), entry(1, 75), entry(2, 70)];
  const quality = { [sha(0)]: maintainability(30, 5), [sha(1)]: maintainability(20, 4), [sha(2)]: maintainability(10, 3) };
  const plain = view(trend(reports, quality), 'smells');
  renderSeries(plain, { compact: false });
  assert.equal(plain.key.hidden, true);
  const changed = view(trend(reports, quality, { [sha(1)]: context('changed') }), 'smells');
  renderSeries(changed, { compact: false });
  assert.equal(changed.key.hidden, false);
  assert.deepEqual(keyItems(changed.key), ['Profile changes:false']);
});

test('each point says when its commit was made, its value and change, and links to its commit', () => {
  const reports = [
    entry(0, 80),
    entry(1, 75, { committedAt: undefined, generatedAt: new Date(start - day).toISOString(), status: 'partial', subject: undefined }),
    entry(2, null, { committedAt: undefined, generatedAt: 'not a date' }),
    entry(3, 72),
  ];
  const data = trend(reports, {}, { [sha(0)]: context('changed') });
  const points = seriesPoints(data, oldestFirst(data), 'coverage', sha(1), link);
  const [oldest, unmeasured, partial, newest] = points;
  assert.equal(oldest!.tip.value, percent(0.72));
  assert.equal(oldest!.tip.change, null);
  assert.equal(oldest!.tip.subject, 'Change 3');
  assert.equal(oldest!.href, `#/c/${sha(3).slice(0, 7)}`);
  assert.equal(unmeasured!.value, null);
  assert.equal(unmeasured!.tip.value, 'No measurement');
  assert.equal(unmeasured!.tip.heading, 'Date unavailable');
  assert.equal(unmeasured!.label, sha(2).slice(0, 7));
  assert.equal(unmeasured!.time, null);
  assert.equal(partial!.current, true);
  assert.equal(partial!.partial, true);
  assert.match(partial!.tip.heading, /^Inspected /);
  assert.equal(partial!.tip.subject, undefined);
  assert.deepEqual(partial!.tip.notes, ['Partial inspection']);
  // Unmeasured before, so no change; the newest crossed a profile change, so none either.
  assert.equal(partial!.tip.change, null);
  assert.deepEqual(newest!.tip.notes, ['Inspection profile changed']);
  assert.equal(newest!.tip.change, null);
  assert.equal(newest!.boundary, 'changed');
  assert.ok(newest!.title.startsWith('0000000, ') && newest!.title.endsWith(`: ${percent(0.8)}`));
});

test('a change from the inspection before is shown on the card and in the accessible name', () => {
  const data = trend([entry(0, 80), entry(1, 75), entry(2, 75)]);
  const [first, same, rise] = seriesPoints(data, oldestFirst(data), 'coverage', sha(0), link);
  assert.equal(first!.tip.change, null);
  assert.deepEqual(same!.tip.change, { text: 'No change', direction: 'same' });
  assert.doesNotMatch(same!.title, /No change/);
  assert.deepEqual(rise!.tip.change, { text: '+5 pp', direction: 'better' });
  assert.ok(rise!.title.endsWith(`: ${percent(0.8)}, +5 pp`));
  assert.equal(previousOf(data, data.reports[2]!), undefined);
  assert.equal(previousOf(data, data.reports[0]!), data.reports[1]);
});

test('flags mark the first best and the first worst value of a series with something to compare', () => {
  assert.deepEqual(plantFlags([0.7, 0.9, 0.6, 0.9, 0.6], 'coverage'), { best: 1, worst: 2 });
  assert.deepEqual(plantFlags([5, 2, 8], 'smells'), { best: 1, worst: 2 });
  assert.deepEqual(plantFlags([5, 2, 8], 'files'), { best: null, worst: null });
  assert.deepEqual(plantFlags([5, null, 8], 'smells'), { best: null, worst: null });
  assert.deepEqual(plantFlags([0.5, 0.5001, 0.5], 'coverage'), { best: null, worst: null });
  const data = trend([entry(0, 90), entry(1, 60), entry(2, 75)]);
  const flagged = seriesPoints(data, oldestFirst(data), 'coverage', sha(0), link);
  assert.deepEqual(flagged.map(point => point.flag), [undefined, 'worst', 'best']);
});

test('the footnote names only what the chart shows', () => {
  const data = trend([entry(0, 80), entry(1, null, { status: 'partial' }), entry(2, 70, { status: 'partial' })], {},
    { [sha(0)]: context('unavailable') });
  const points = seriesPoints(data, oldestFirst(data), 'coverage', sha(0), link);
  assert.equal(trendLegend(points), 'Dashed dots mark partial inspections. Dotted lines mark missing profile information.');
  assert.equal(trendLegend(points, false), 'Dashed dots mark partial inspections.');
  assert.equal(trendLegend([]), '');
});

test('remediation time ticks in hours from two hours on, and changes read with their sign', () => {
  assert.equal(tickUnit([30, 119], 'effort'), 1);
  assert.equal(tickUnit([30, -150, null], 'effort'), 60);
  assert.equal(tickUnit([500], 'smells'), 1);
  assert.equal(signedDuration(0.3), '0 min');
  assert.equal(signedDuration(45), '+45 min');
  assert.equal(signedDuration(-150), '−2 h 30 min');
});

test('debt changes are bars of the change from the inspection before, with the total and the reason for no change', () => {
  const reports = [entry(0, 80), entry(1, 80), entry(2, 80), entry(3, 80), entry(4, 80)];
  const quality = { [sha(0)]: maintainability(90), [sha(1)]: maintainability(120), [sha(2)]: maintainability(null),
    [sha(3)]: maintainability(60), [sha(4)]: maintainability(30) };
  const data = trend(reports, quality, { [sha(1)]: context('changed') });
  // The window starts at the second oldest: its change is measured from the oldest, outside the window.
  const shown = oldestFirst(data).slice(1);
  const bars = debtChanges(data, shown, sha(0), link);
  assert.deepEqual(bars.map(bar => bar.value), [30, null, null, -30]);
  assert.deepEqual(bars.map(bar => bar.tip.value), ['+30 min', 'Not measured', 'Profile changed', '−30 min']);
  assert.deepEqual(bars.map(bar => bar.tip.notes[0]), ['1 h in total', undefined, '2 h in total', '1 h 30 min in total']);
  assert.ok(bars.every(bar => bar.flag === undefined && bar.tip.change === null));
  assert.match(bars[3]!.title, /^0000000, .+: −30 min$/);
  const full = debtChanges(data, oldestFirst(data), sha(0), link);
  assert.equal(full[0]!.tip.value, 'First inspection');
  const gap = trend([entry(0, 80), entry(1, 80)], { [sha(0)]: maintainability(10) });
  assert.equal(debtChanges(gap, oldestFirst(gap), sha(0), link)[1]!.tip.value, 'Not measured before');
});
