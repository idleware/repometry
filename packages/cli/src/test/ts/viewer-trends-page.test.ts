import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { definitionOf, useCatalog } from '@repometry/report/internal/html/app/viewer-metrics.js';
import { renderTrendsPage } from '@repometry/report/internal/html/app/viewer-trends.js';
import type { Period, TrendData, TrendView } from '@repometry/report/internal/html/app/viewer-trends.js';
import type { InspectionContext } from '@repometry/report/internal/json/wire/inspection-context-model.js';
import type { QualitySummary } from '@repometry/report/internal/json/wire/domain-types.js';
import type { PublicHistoryEntry } from '@repometry/report/internal/json/wire/public-history-model.js';

useCatalog([]);

const day = 86_400_000;
const start = Date.UTC(2026, 10, 1, 12);
const sha = (index: number) => index.toString(16).padStart(4, '0').repeat(10);

/** The inspection `index` days before the newest, with line coverage `covered` of 100 lines. */
function entry(index: number, covered: number | null): PublicHistoryEntry {
  const at = new Date(start - index * day).toISOString();
  return { sha: sha(index), generatedAt: at, committedAt: at, subject: `Change ${index}`, status: 'complete', files: 10, parsed: 10,
    lines: 1000, functions: 40, maxComplexity: 6, lineCoverage: covered === null ? null : { covered, total: 100 } };
}

interface Measured {
  readonly effort?: number;
  readonly grade?: 'A' | 'B' | 'C';
  readonly scope?: { measuredFiles: number; totalFiles: number };
  readonly kinds?: { osi: number; other: number; unknown: number };
}

function summary({ effort, grade = 'B', scope, kinds }: Measured): QualitySummary {
  return {
    codeLines: 800, comments: 50, classes: 4, cognitiveComplexity: 20, duplication: null,
    maintainability: effort === undefined ? null : { smells: 3, effortMinutes: effort, debtRatio: effort / 10_000, grade, ...scope ? { gradeCoverage: scope } : {} },
    ...kinds ? { legal: { grade: 'A', checked: kinds.osi + kinds.other + kinds.unknown, inputs: 1, licenseKinds: kinds, low: 0, medium: 0, high: 0, unknown: 0 } } : {},
  };
}

const link = (commit: string, view?: TrendView, period?: Period) => `#trends/${commit.slice(0, 7)}/${view ?? ''}/${period ?? ''}`;

function history(reports: PublicHistoryEntry[], quality: Record<string, QualitySummary> = {},
  context: Record<string, InspectionContext> | null = null): TrendData {
  return { reports, quality, context, compact: false, link };
}

/** A history of three inspections, newest first, with debt, coverage, security findings and licenses. */
function measuredHistory(contexts: Record<string, InspectionContext> | null = null): TrendData {
  const reports = [entry(0, 80), entry(1, 75), entry(2, 70)];
  return history(reports, {
    [sha(0)]: summary({ effort: 90, scope: { measuredFiles: 3, totalFiles: 4 }, kinds: { osi: 89, other: 3, unknown: 1 } }),
    [sha(1)]: summary({ effort: 120, kinds: { osi: 85, other: 3, unknown: 0 } }),
    [sha(2)]: summary({ effort: 60 }),
  }, contexts ?? { [sha(0)]: { exclusions: null, boundary: null, security: { low: 2, medium: 0, high: 1, unknown: 0 } } });
}

function page(data: TrendData, selected = data.reports[0]!, view?: TrendView, period?: Period) {
  resetDom();
  const container = document.createElement('main');
  document.body.append(container);
  renderTrendsPage(container, data, selected, view, period);
  return { container };
}

const texts = (root: ParentNode, selector: string) => [...root.querySelectorAll(selector)].map(node => node.textContent);

test('the page opens on technical debt, titled, with its definition and the sidebar beside a resize handle', () => {
  const { container } = page(measuredHistory());
  assert.equal(container.querySelector('h2.trend-headline')!.textContent, 'Technical debt');
  const layout = container.querySelector('.trends-layout')!;
  assert.deepEqual([...layout.children].map(child => child.className), ['trend-main', 'fx-splitter', 'trend-picker fx-aside']);
  assert.ok(container.querySelector('.trend-frame .chart svg.tc'));
  assert.ok(texts(container, '.trend-frame > p.detail').includes(definitionOf('debt')));
});

test('the sidebar groups the series with each group\'s reading and each series\' value at the selected commit', () => {
  const { container } = page(measuredHistory());
  const nav = container.querySelector('nav.trend-nav')!;
  assert.equal(nav.getAttribute('aria-label'), 'Trend series');
  const groups = [...nav.querySelectorAll('.trend-group')];
  assert.deepEqual(groups.map(group => group.querySelector('h3')!.firstChild!.textContent),
    ['Maintainability', 'Coverage', 'Security', 'Legal', 'Size']);
  const readings = groups.map(group => {
    const reading = group.querySelector<HTMLElement>('.trend-reading-grade');
    return reading ? `${reading.textContent}/${reading.dataset.grade}` : null;
  });
  assert.equal(readings[0], 'B/B');
  assert.equal(readings[1], `${new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(0.8)}/B`);
  assert.equal(readings[2], 'D/D');
  assert.equal(readings[3], 'A/A');
  assert.equal(readings[4], null);
  assert.deepEqual(texts(groups[0]!, '.trend-group-note'), ['Graded on 3 of 4 files']);
  const current = nav.querySelector('a[aria-current="page"]')!;
  assert.equal(current.firstChild!.textContent, 'Technical debt');
  assert.equal(current.getAttribute('href'), link(sha(0), 'debt', 'all'));
  // Hand-drawn views carry no value; measured series carry theirs.
  const changes = [...nav.querySelectorAll('a')].find(anchor => anchor.firstChild!.textContent === 'Technical debt changes')!;
  assert.equal(changes.querySelector('.trend-value'), null);
  const smells = [...nav.querySelectorAll('a')].find(anchor => anchor.firstChild!.textContent === 'Code smells')!;
  assert.equal(smells.querySelector('.trend-value')!.textContent, '3');
  assert.equal(smells.getAttribute('href'), link(sha(0), 'smells', 'all'));
});

test('a group without a reading at the selected commit shows only its name', () => {
  const data = measuredHistory();
  const { container } = page(data, data.reports[2]);
  const titles = [...container.querySelectorAll('.trend-group h3')];
  // The oldest commit has a grade but no security findings, licenses, or graded scope note.
  assert.deepEqual(titles.map(title => title.querySelector('.trend-reading') !== null), [true, true, false, false, false]);
  assert.equal(container.querySelectorAll('.trend-group-note').length, 0);
});

test('the narrow-screen select lists the same series in groups and opens the one picked', () => {
  const data = measuredHistory();
  const { container } = page(data, data.reports[1]);
  const select = container.querySelector<HTMLSelectElement>('.trend-select select')!;
  assert.equal(container.querySelector('.trend-select')!.firstChild!.textContent, 'Series');
  assert.deepEqual([...select.querySelectorAll('optgroup')].map(group => group.label), ['Maintainability', 'Coverage', 'Security', 'Legal', 'Size']);
  assert.equal(select.value, 'debt');
  select.value = 'coverage';
  select.dispatchEvent(new Event('change'));
  assert.equal(location.hash, link(sha(1), 'coverage', 'all'));
});

test('the period offers the last 30 and 100 inspections only where the history is longer, and changes the address', () => {
  const long = history(Array.from({ length: 150 }, (_, index) => entry(index, 70 + (index % 5))));
  const { container } = page(long, long.reports[0], 'coverage', '100');
  const select = container.querySelector<HTMLSelectElement>('.trend-period select')!;
  assert.equal(container.querySelector('.trend-period .visually-hidden')!.textContent, 'Period');
  assert.deepEqual([...select.options].map(option => option.textContent), ['Last 30 inspections', 'Last 100 inspections', 'All 150 inspections']);
  assert.equal(select.value, '100');
  assert.equal(container.querySelector('svg.tc')!.getAttribute('aria-label'), '100 commits; arrow keys move between them, Enter opens one');
  select.value = '30';
  select.dispatchEvent(new Event('change'));
  assert.equal(location.hash, link(sha(0), 'coverage', '30'));
  // A short history offers all of it, and a longer period than it has reads as all.
  const short = history([entry(0, 80), entry(1, 75)]);
  const shortPage = page(short, short.reports[0], 'coverage', '100');
  const options = [...shortPage.container.querySelectorAll<HTMLOptionElement>('.trend-period option')];
  assert.deepEqual(options.map(option => `${option.textContent}:${option.selected}`), ['All 2 inspections:true']);
});

test('a requested series this history lacks falls back to debt, or to the first series it has', () => {
  const { container } = page(measuredHistory(), undefined, 'security-high');
  assert.equal(container.querySelector('h2')!.textContent, 'Technical debt');
  const bare = history([entry(0, 80), entry(1, 70)]);
  const fallback = page(bare, bare.reports[0], 'legal');
  assert.equal(fallback.container.querySelector('h2')!.textContent, 'Peak cyclomatic');
  assert.equal(fallback.container.querySelector('nav a[aria-current="page"]')!.firstChild!.textContent, 'Peak cyclomatic');
});

test('a series not measured in the shown inspections says so', () => {
  // Only the oldest inspections measured coverage; the last 30 did not.
  const reports = Array.from({ length: 40 }, (_, index) => entry(index, index >= 35 ? 70 : null));
  const data = history(reports);
  const { container } = page(data, data.reports[0], 'coverage', '30');
  assert.equal(container.querySelector('h2')!.textContent, 'Line coverage');
  assert.equal(container.querySelector('.chart .empty')!.textContent, 'No measurements for this series in the shown inspections.');
  assert.equal(container.querySelector('svg.tc'), null);
});

test('technical debt changes are bars with the definition, and a profile switch where the profile changed', () => {
  const plain = page(measuredHistory(), undefined, 'debt-changes');
  assert.equal(plain.container.querySelector('h2')!.textContent, 'Technical debt changes');
  assert.ok(plain.container.querySelector('svg.tc.tc-bars'));
  assert.equal(plain.container.querySelector<HTMLElement>('p.trend-key')!.hidden, true);
  assert.ok(texts(plain.container, '.trend-frame > p.detail').includes('Change in estimated remediation time from the previous inspection.'));
  // The newest commit removed 30 minutes of debt, and its bar is labelled with the signed change.
  assert.ok(texts(plain.container, 'text.tc-value-current').includes('−30 min'));

  const data = measuredHistory({ [sha(1)]: { exclusions: null, boundary: 'changed' } });
  const { container } = page(data, data.reports[0], 'debt-changes');
  const key = container.querySelector<HTMLElement>('p.trend-key')!;
  assert.equal(key.hidden, false);
  const legend = container.querySelector<HTMLElement>('p.detail.legend')!;
  assert.equal(legend.hidden, true);
  assert.equal(container.querySelectorAll('line.tc-profile-changed').length, 0);
  key.querySelector<HTMLButtonElement>('.trend-key-profile')!.click();
  assert.equal(key.querySelector('.trend-key-profile')!.getAttribute('aria-pressed'), 'true');
  assert.equal(document.activeElement, key.querySelector('.trend-key-profile'));
  assert.equal(container.querySelectorAll('line.tc-profile-changed').length, 1);
  assert.equal(legend.textContent, 'Dashed lines mark profile changes.');
  assert.equal(legend.hidden, false);
  // The legend follows the chart, after the definition.
  assert.equal(container.querySelector('.trend-frame')!.lastElementChild, legend);
  key.querySelector<HTMLButtonElement>('.trend-key-profile')!.click();
  assert.equal(container.querySelectorAll('line.tc-profile-changed').length, 0);
});

test('license kinds draw a line per kind with a key counting each kind at the selected commit', () => {
  const data = measuredHistory();
  // An old link to one kind of license opens the chart of all of them.
  const { container } = page(data, data.reports[0], 'osi-licenses');
  assert.equal(container.querySelector('h2')!.textContent, 'License kinds');
  const key = container.querySelector('p.trend-key.license-kinds')!;
  assert.deepEqual([...key.querySelectorAll('.trend-key-kind')].map(item => [
    item.querySelector<HTMLElement>('.license-swatch')!.dataset.band, item.childNodes[1]!.textContent, item.querySelector('.trend-key-count')!.textContent,
  ]), [['0', 'OSI-approved', '89'], ['2', 'Other', '3'], ['none', 'Unknown', '1']]);
  const svg = container.querySelector('svg.tc.tc-kinds')!;
  assert.equal(svg.getAttribute('aria-label'),
    `Checked dependencies by license kind at ${sha(0).slice(0, 7)}: OSI-approved: 89, Other: 3, Unknown: 1. 3 commits; arrow keys move between them, Enter opens one`);
  assert.ok(texts(container, '.trend-frame > p.detail').includes(
    'Checked dependencies by license kind: OSI-approved, other licenses, and licenses that could not be identified.'));
  // Each inspection's card gives its total and every kind; one without licenses says it has no measurement.
  const points = [...svg.querySelectorAll('a.tc-point')];
  assert.match(points.at(-1)!.getAttribute('aria-label')!, /: OSI-approved: 89, Other: 3, Unknown: 1, total 93$/);
  svg.dispatchEvent(new FocusEvent('focus'));
  const tip = container.querySelector('.tc-tip')!;
  assert.equal(tip.querySelector('.tc-tip-value')!.textContent, 'Total: 93');
  assert.deepEqual(texts(tip, '.tc-tip-note'), ['OSI-approved: 89', 'Other: 3', 'Unknown: 1']);
  svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
  assert.equal(tip.querySelector('.tc-tip-value')!.textContent, 'No measurement');
  assert.deepEqual(texts(tip, '.tc-tip-note'), []);
});

test('license kinds at a commit without licenses count nothing in the key and summarise without a commit', () => {
  const data = measuredHistory();
  const { container } = page(data, data.reports[2], 'license-kinds');
  assert.deepEqual(texts(container, '.trend-key-count'), ['—', '—', '—']);
  assert.match(container.querySelector('svg.tc')!.getAttribute('aria-label')!, /^Checked dependencies by license kind\. 3 commits/);
});

test('license kinds not read in the shown inspections say so, under a key that still names every kind', () => {
  const reports = Array.from({ length: 35 }, (_, index) => entry(index, 70));
  const data = history(reports, { [sha(34)]: summary({ kinds: { osi: 5, other: 0, unknown: 0 } }) });
  const { container } = page(data, data.reports[0], 'license-kinds', '30');
  assert.equal(container.querySelector('.chart .empty')!.textContent, 'No measurements for this series in the shown inspections.');
  assert.deepEqual(texts(container, '.trend-key-kind .trend-key-count'), ['—', '—', '—']);
  assert.equal(container.querySelector('svg.tc'), null);
});

test('code lines are drawn with all lines on the left scale and commits on the right, and the definition names both line counts', () => {
  const reports = [{ ...entry(0, 80), allLines: 5000, commitCount: 30 }, { ...entry(1, 75), allLines: 4800, commitCount: 25 }, entry(2, 70)];
  const data = history(reports, { [sha(0)]: summary({}), [sha(1)]: summary({}), [sha(2)]: summary({}) });
  const { container } = page(data, data.reports[0], 'code-lines');
  assert.deepEqual(texts(container, '.trend-key-item'), ['Code lines', 'All lines', 'Commits']);
  assert.equal(container.querySelectorAll('path.tc-line-shared').length, 1);
  assert.equal(container.querySelectorAll('path.tc-line-secondary').length, 1);
  assert.ok(container.querySelectorAll('text.tc-tick-secondary').length > 0);
  assert.ok(texts(container, '.trend-frame > p.detail').includes('Lines of code, excluding blanks and comments. '
    + 'All lines counts every line of every file in the inspection scope, including files no plugin reads.'));
  // A history saved before all lines and commits were recorded draws code lines alone.
  const old = page(history([entry(0, 80), entry(1, 75)], { [sha(0)]: summary({}), [sha(1)]: summary({}) }), undefined, 'code-lines');
  assert.deepEqual(texts(old.container, '.trend-key-item'), []);
  assert.equal(old.container.querySelectorAll('path.tc-line-secondary, path.tc-line-shared').length, 0);
});
