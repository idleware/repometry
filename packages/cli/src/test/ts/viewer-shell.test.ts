import { loadShell, resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { areaMetrics, areaOf, firstArea, readOptional, renderTrend, showPage, showTab, showTitle, updateDetailsTabs, updateTabs, verdictTabs }
  from '@repometry/report/internal/html/app/viewer-shell.js';
import type { ViewerData } from '@repometry/report/internal/html/app/viewer-data.js';
import type { BuiltinMetric } from '@repometry/report/internal/html/app/viewer-metrics.js';
import type { TrendData } from '@repometry/report/internal/html/app/viewer-trend-data.js';
import type { InspectionDetails } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import type { QualitySummary } from '@repometry/report/internal/json/wire/domain-types.js';
import type { PublicHistoryEntry } from '@repometry/report/internal/json/wire/public-history-model.js';

const entry = (sha: string, extra: Partial<PublicHistoryEntry> = {}): PublicHistoryEntry => ({
  sha: sha.padEnd(40, '0'), generatedAt: '2026-11-21T10:00:00.000Z', status: 'complete', files: 1, parsed: 1,
  lines: 1, functions: 1, maxComplexity: 1, lineCoverage: null, ...extra,
});

const quality = (extra: Partial<QualitySummary> = {}): QualitySummary => ({
  codeLines: null, comments: null, classes: null, cognitiveComplexity: null, duplication: null, maintainability: null, ...extra,
});

const viewerData = (reports: readonly PublicHistoryEntry[], bySha: Record<string, QualitySummary> = {}): ViewerData => ({
  reports, quality: bySha, context: {}, counts: {}, pullReviewCount: 0, loadDetails: async () => null,
});

const byId = (id: string) => document.getElementById(id)!;
const originalFetch = globalThis.fetch;

beforeEach(() => {
  resetDom();
  loadShell();
});

afterEach(() => { globalThis.fetch = originalFetch; });

test('each quality area charts its metric, and a metric names its area back', () => {
  assert.equal(areaMetrics.maintainability, 'debt');
  assert.equal(areaOf('coverage'), 'coverage');
  assert.equal(areaOf('code-lines'), 'digest');
  assert.equal(areaOf('complexity'), undefined);
});

test('the Overview opens on maintainability, else coverage, else legal, else complexity', () => {
  const a = entry('a');
  const graded = quality({ maintainability: { smells: 1, effortMinutes: 30, debtRatio: .02, grade: 'A' } });
  assert.equal(firstArea(viewerData([a], { [a.sha]: graded })), 'debt');
  assert.equal(firstArea(viewerData([entry('b', { lineCoverage: { covered: 8, total: 10 } })])), 'coverage');
  const legal = quality({ legal: { grade: 'A', checked: 10, inputs: 1, low: 0, medium: 0, high: 0, unknown: 0 } });
  assert.equal(firstArea(viewerData([a], { [a.sha]: legal })), 'legal');
  assert.equal(firstArea(viewerData([a], { [a.sha]: quality() })), 'complexity');
});

test('the quality tabs mark the clicked one as the only selected and focusable tab', () => {
  const chosen: BuiltinMetric[] = [];
  const mark = verdictTabs(metric => chosen.push(metric));
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('.verdict-tab')];
  const selected = () => tabs.filter(tab => tab.getAttribute('aria-selected') === 'true').map(tab => tab.dataset.metric);
  mark('coverage');
  assert.deepEqual(selected(), ['coverage']);
  assert.deepEqual(tabs.filter(tab => tab.tabIndex === 0).map(tab => tab.dataset.metric), ['coverage']);
  tabs.find(tab => tab.dataset.metric === 'security')!.click();
  assert.deepEqual(selected(), ['security']);
  assert.deepEqual(chosen, ['security']);
});

test('arrow keys move between the visible quality tabs and wrap around', () => {
  const chosen: BuiltinMetric[] = [];
  verdictTabs(metric => chosen.push(metric));
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('.verdict-tab')];
  const order = tabs.map(tab => tab.dataset.metric);
  assert.deepEqual(order, ['code-lines', 'dependencies', 'coverage', 'debt', 'security', 'legal']);
  byId('dependencies-verdict').hidden = true;
  const press = (tab: HTMLButtonElement, key: string) => tab.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  press(tabs[0]!, 'ArrowRight');
  assert.deepEqual(chosen, ['coverage']);
  assert.equal(document.activeElement, tabs[2]);
  press(tabs[0]!, 'ArrowLeft');
  assert.deepEqual(chosen, ['coverage', 'legal']);
  press(tabs[0]!, 'Enter');
  assert.equal(chosen.length, 2);
});

test('the navigation shows or hides a page tab, and ignores a page without one', () => {
  const tab = document.querySelector<HTMLAnchorElement>('#navigation a[data-page="issues"]')!;
  showTab('issues', true);
  assert.equal(tab.hidden, false);
  showTab('issues', false);
  assert.equal(tab.hidden, true);
  assert.doesNotThrow(() => showTab('pulls', true));
});

test('issue and diagnostic tabs carry their counts, and diagnostics leaves the bar when there are none', () => {
  const diagnostics = document.querySelector<HTMLAnchorElement>('#navigation a[data-page="diagnostics"]')!;
  updateTabs('overview', 1234, 0);
  assert.equal(byId('issues-count').textContent, (1234).toLocaleString());
  assert.equal(byId('diagnostics-count').textContent, '0');
  assert.equal(diagnostics.hidden, true);
  updateTabs('diagnostics', 0, 0);
  assert.equal(diagnostics.hidden, false);
  const details = { diagnostics: [{}, {}], findings: [{}] } as unknown as InspectionDetails;
  updateDetailsTabs('overview', details);
  assert.equal(byId('issues-count').textContent, '1');
  assert.equal(byId('diagnostics-count').textContent, '2');
  assert.equal(diagnostics.hidden, false);
  updateDetailsTabs('overview', { diagnostics: [] } as unknown as InspectionDetails);
  assert.equal(byId('issues-count').textContent, '0');
});

test('showing a page reveals only its section and points every tab and the brand at the commit', () => {
  const sha = 'a'.repeat(40);
  showPage({ page: 'metrics', sha });
  assert.equal(byId('metrics').hidden, false);
  assert.equal(byId('overview').hidden, true);
  const metrics = document.querySelector<HTMLAnchorElement>('#navigation a[data-page="metrics"]')!;
  assert.equal(metrics.getAttribute('aria-current'), 'page');
  assert.equal(metrics.getAttribute('href'), `#metrics?sha=${sha}`);
  assert.equal(document.querySelectorAll('#navigation a[aria-current]').length, 1);
  assert.equal(document.querySelector('.brand')!.getAttribute('href'), `#overview?sha=${sha}`);
  showPage({ page: 'pulls', sha });
  assert.equal(metrics.hasAttribute('aria-current'), false);
});

test('a page change made from inside the page scrolls to the top and moves focus to the new page', () => {
  const scrolls: unknown[] = [];
  const scrollTo = window.scrollTo;
  (window as unknown as { scrollTo: (options: unknown) => void }).scrollTo = options => scrolls.push(options);
  try {
    const sha = 'b'.repeat(40);
    showPage({ page: 'metrics', sha });
    const inside = document.createElement('button');
    byId('metrics-content').append(inside);
    inside.focus();
    showPage({ page: 'hotspots', sha });
    assert.equal(document.activeElement, byId('hotspots'));
    assert.equal(byId('hotspots').tabIndex, -1);
    assert.deepEqual(scrolls, [{ top: 0 }]);
    // From outside the page (focus on the navigation), focus stays where it is.
    const tab = document.querySelector<HTMLAnchorElement>('#navigation a[data-page="trends"]')!;
    tab.focus();
    showPage({ page: 'trends', sha });
    assert.equal(document.activeElement, tab);
    assert.equal(scrolls.length, 2);
    // The same page again does not scroll.
    showPage({ page: 'trends', sha });
    assert.equal(scrolls.length, 2);
  } finally {
    (window as unknown as { scrollTo: typeof scrollTo }).scrollTo = scrollTo;
  }
});

const trendData = (reports: readonly PublicHistoryEntry[]): TrendData => ({
  reports, quality: {}, context: null, compact: false, reviews: 0, link: sha => `#trends?sha=${sha}`,
});

test('the Overview chart draws the selected metric by commit and names it for screen readers', () => {
  const reports = [
    entry('c3', { committedAt: '2026-11-20T09:00:00.000Z', maxComplexity: 14 }),
    entry('c2', { committedAt: '2026-11-19T09:00:00.000Z', maxComplexity: 12 }),
    entry('c1', { committedAt: '2026-11-18T09:00:00.000Z', maxComplexity: 9 }),
  ];
  renderTrend(trendData(reports), reports[0]!, 'complexity', false);
  assert.equal(byId('chart').hidden, false);
  assert.equal(byId('trend-empty').hidden, true);
  assert.equal(byId('trend').dataset.empty, 'false');
  assert.match(byId('trend-title').textContent!, / by commit$/);
  assert.ok(byId('chart').querySelector('svg'));
  assert.ok(byId('chart').querySelector(`a[href="#overview?sha=${reports[1]!.sha}"]`));
});

test('a metric with no measurements leaves one empty line instead of a chart', () => {
  const reports = [entry('d2', { maxComplexity: null }), entry('d1', { maxComplexity: null })];
  renderTrend(trendData(reports), reports[0]!, 'complexity', true);
  assert.equal(byId('chart').hidden, true);
  assert.equal(byId('trend-empty').hidden, false);
  assert.equal(byId('trend').dataset.empty, 'true');
  assert.equal(byId('trend-detail').hidden, true);
});

test('an optional file is read as JSON, and a missing or broken one reads as nothing', async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (path: string) => {
    asked.push(path);
    if (path === 'present.json') return new Response('{"pulls":3}', { status: 200 });
    if (path === 'broken.json') return new Response('{', { status: 200 });
    if (path === 'offline.json') throw new TypeError('Failed to fetch');
    return new Response('', { status: 404 });
  }) as typeof fetch;
  assert.deepEqual(await readOptional('present.json'), { pulls: 3 });
  assert.equal(await readOptional('missing.json'), null);
  assert.equal(await readOptional('broken.json'), null);
  assert.equal(await readOptional('offline.json'), null);
  assert.deepEqual(asked, ['present.json', 'missing.json', 'broken.json', 'offline.json']);
});

test('the repo name from the export titles the tab and the header; the Digest card stays Repo', () => {
  const before = document.title;
  showTitle();
  assert.equal(document.title, before);
  assert.equal(byId('project-name').textContent, 'Repository report');
  const meta = document.querySelector<HTMLMetaElement>('meta[name="repometry-project"]')!;
  meta.content = '  idleware/repometry ';
  showTitle();
  assert.equal(document.title, 'idleware/repometry · Repometry');
  assert.equal(byId('project-name').textContent, 'idleware/repometry');
  // A title the user gave is plain; it may only break after a slash.
  assert.equal(byId('project-name').innerHTML, 'idleware/<wbr>repometry');
  assert.equal(byId('digest-title').textContent, 'Repo');
  // A repo's recorded name sets every part before the last apart, and adds no space to the text.
  meta.dataset.repository = '';
  meta.content = 'group/sub/tool';
  showTitle();
  const heading = byId('project-name');
  assert.equal(document.title, 'group/sub/tool · Repometry');
  assert.equal(heading.textContent, 'group/sub/tool');
  assert.deepEqual([...heading.querySelectorAll('.topbar-owner')].map(part => part.textContent), ['group', 'sub']);
  assert.equal(heading.lastChild?.textContent, 'tool');
  meta.content = 'tool';
  showTitle();
  assert.equal(heading.innerHTML, 'tool');
});
