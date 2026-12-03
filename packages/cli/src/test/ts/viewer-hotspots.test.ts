import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { fileMetricsSchema } from '@repometry/report/internal/json/wire/file-metrics-model.js';
import type { FileMetricsReport } from '@repometry/report/internal/json/wire/file-metrics-model.js';
import type { InspectionDetails } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import type { MetricDescriptor } from '@repometry/report/internal/json/wire/summary-model.js';
import { diagnosticsView } from '@repometry/report/internal/html/app/viewer-diagnostics.js';
import { hotspotView } from '@repometry/report/internal/html/app/viewer-hotspots.js';
import type { HotspotMetric, LinkOptions, Metrics, Navigation, Preferences, View } from '@repometry/report/internal/html/app/viewer-inspection.js';
import { useDetails } from '@repometry/report/internal/html/app/viewer-inspection.js';

function href(view: View, options: LinkOptions = {}): string {
  const query = Object.entries(options).filter(([, value]) => value !== undefined && value !== '').map(([key, value]) => `${key}=${value}`).join('&');
  return `#${view}${query ? `?${query}` : ''}`;
}

function navigation(extra: Partial<Navigation> = {}): Navigation {
  return { directory: '', file: '', href, ...extra };
}

const settingsFor = (hotspot = 'complexity' as HotspotMetric): Preferences =>
  ({ mode: 'list', sort: 0, ascending: true, hotspot, columns: new Map(), unanalysed: false });

/** Two plugin metrics: one where fewer is better, one where more is. */
const catalog: MetricDescriptor[] = [
  { id: 'acme.todo-count/v1', label: 'TODO comments', unit: 'count', scope: 'file', aggregate: 'sum', better: 'lower' },
  { id: 'acme.doc-ratio/v1', label: 'Documented share', unit: 'count', scope: 'file', aggregate: 'sum', better: 'higher' },
  { id: 'acme.tokens/v1', label: 'Tokens', unit: 'count', scope: 'file', aggregate: 'sum', better: 'none' },
];

function file(path: string, peak: number | null, extra: Partial<Metrics> = {}): Metrics {
  return { path, lines: 100, functions: 2, complexity: peak === null ? null : { sum: peak, maximum: peak, measuredFunctions: 2 },
    lineCoverage: { covered: 50, total: 100 }, diagnosticCount: 0, quality: { codeLines: 80, churn: 3 }, ...extra };
}

const files = [
  file('src/core/engine.ts', 42, { values: { 0: 0, 1: 5 } }),
  file('src/core/util.ts', 7, { values: { 0: 3, 1: 9 } }),
  file('src/main.ts', 3, { values: { 0: 1 } }),
  file('README.md', null, { lineCoverage: null, quality: undefined }),
];

function details(metrics: Partial<FileMetricsReport> = {}, extra: Partial<InspectionDetails> = {}): InspectionDetails {
  return {
    metrics: { schema: fileMetricsSchema, subject: { kind: 'commit', id: 'a'.repeat(40) }, generatedAt: '2026-11-01T00:00:00Z',
      status: 'complete', scope: { files: files.length, parsed: 3 }, files,
      directories: [{ path: '', files: 4, lines: 400, functions: 6, complexity: { sum: 52, maximum: 42, measuredFunctions: 6 }, lineCoverage: null,
        diagnosticCount: 0, sizeMeasuredFiles: 4, coverageMeasuredFiles: 3 }],
      unassignedDiagnostics: 0, catalog,
      hotspots: { complexity: ['src/core/engine.ts', 'src/core/util.ts', 'src/main.ts', 'gone.ts'], missedLines: [], churn: ['src/main.ts'] },
      churnWindow: { endingAt: '2026-11-01T00:00:00Z', commits: 500, shallow: true, capReached: true, lookbackDays: 90, maxCommits: 500 },
      ...metrics },
    functions: [], diagnostics: [], ...extra,
  };
}

function render(inspection: InspectionDetails, nav: Partial<Navigation> = {}, settings = settingsFor(), directory = '') {
  useDetails(inspection);
  const page = document.createElement('section');
  page.append(document.createElement('h2'), hotspotView(inspection, navigation(nav), settings, directory));
  document.body.append(page);
  return page;
}

const texts = (root: ParentNode, selector: string) => [...root.querySelectorAll(selector)].map(node => node.textContent?.trim());
const select = (page: HTMLElement) => page.querySelector<HTMLSelectElement>('select')!;
const rank = (page: HTMLElement) => page.querySelector<HTMLElement>('.fx-rank')!;

function choose(page: HTMLElement, value: string): void {
  select(page).value = value;
  select(page).dispatchEvent(new Event('change'));
}

beforeEach(() => resetDom('http://localhost/#hotspots'));

test('files rank by their most complex function, worst first, each with its folder, bar and score', () => {
  const page = render(details());
  assert.equal(rank(page).querySelector('h2')?.textContent, 'Peak cyclomatic by file');
  assert.equal(rank(page).dataset.palette, 'heat');
  // A ranked path the folder no longer holds is left out.
  assert.deepEqual(texts(rank(page), '.fx-rank-link'), ['engine.tssrc/core', 'util.tssrc/core', 'main.tssrc']);
  assert.deepEqual(texts(rank(page), '.fx-rank-score'), ['42', '7', '3']);
  assert.equal(rank(page).querySelector('.fx-rank-link')?.getAttribute('href'), '#metrics?directory=src/core&file=src/core/engine.ts');
  const marks = [...rank(page).querySelectorAll<HTMLElement>('.fx-rank-mark')];
  assert.deepEqual(marks.map(mark => mark.dataset.band), ['3', '1', '0']);
  assert.equal(marks[0]!.style.getPropertyValue('--length'), '100%');
  assert.equal(marks[0]!.getAttribute('aria-hidden'), 'true');
  assert.equal(page.querySelector<HTMLElement>('.fx-churn-provenance')!.hidden, true);
  assert.equal(page.querySelector<HTMLElement>('nav[aria-label="Ranking pages"]')!.hidden, true);
});

test('the ranking offers Repometry’s measures and other plugins’ ranked metrics, churn named by its window', () => {
  const page = render(details());
  assert.deepEqual(texts(select(page), 'option'), ['Peak cyclomatic', 'Cognitive complexity', 'Uncovered lines', 'Duplicated lines',
    'Changes in 90 days', 'TODO comments', 'Documented share']);
  const plain = render(details({ churnWindow: undefined }));
  assert.equal(select(plain).querySelectorAll('option')[4]!.textContent, 'Git churn');
});

test('choosing churn says what the count misses, and the address remembers the choice', () => {
  const settings = settingsFor();
  const page = render(details(), {}, settings);
  choose(page, 'churn');
  assert.equal(settings.hotspot, 'churn');
  assert.equal(location.hash, '#hotspots?rank=churn');
  const caveat = page.querySelector<HTMLElement>('.fx-churn-provenance')!;
  assert.equal(caveat.hidden, false);
  assert.equal(caveat.textContent, 'The checkout is shallow, so older changes are missing. Only the latest 500 commits were scanned.');
  assert.equal(rank(page).dataset.palette, 'neutral');
  assert.deepEqual(texts(rank(page), '.fx-rank-score'), ['3']);
  const unknown = render(details({ churnWindow: undefined }), { rank: 'churn' });
  assert.equal(unknown.querySelector('.fx-churn-provenance')?.textContent, 'Git history is unavailable for this inspection.');
  choose(page, 'complexity');
  assert.equal(caveat.hidden, true);
});

test('a link opens the ranking it names, and a remembered choice the inspection cannot rank falls back to complexity', () => {
  const linked = render(details(), { rank: 'cognitive' });
  assert.equal(select(linked).value, 'cognitive');
  // No file counts cognitive complexity: the ranking says there is nothing measured.
  assert.equal(rank(linked).querySelector('.fx-note')?.textContent, 'No measurements for cognitive complexity in this folder.');
  const settings = settingsFor('acme.gone/v1' as HotspotMetric);
  const fallback = render(details(), { rank: 'nonsense' }, settings);
  assert.equal(settings.hotspot, 'complexity');
  assert.equal(select(fallback).value, 'complexity');
});

test('measured files with nothing to rank say so', () => {
  const page = render(details({ hotspots: { complexity: [], missedLines: [] } }));
  choose(page, 'missedLines');
  assert.equal(rank(page).querySelector('h2')?.textContent, 'Uncovered lines by file');
  // Coverage speaks the grade steps of its mark: well covered is green, not the heat scale's first yellow.
  assert.equal(rank(page).dataset.palette, 'grade');
  assert.equal(rank(page).querySelector('.fx-note')?.textContent, 'No files with uncovered lines above zero.');
  assert.equal(rank(page).querySelector('ol'), null);
});

test('another plugin’s metric ranks worst first: zeros stay off where fewer is better, every file ranks where more is', () => {
  const page = render(details());
  choose(page, 'todo-count');
  assert.equal(rank(page).querySelector('h2')?.textContent, 'TODO comments by file');
  assert.deepEqual(texts(rank(page), '.fx-rank-score'), ['3', '1']);
  assert.deepEqual(texts(rank(page), '.fx-rank-link').map(text => text?.split('.ts')[0]), ['util', 'main']);
  choose(page, 'doc-ratio');
  // Higher is better: the least documented file comes first, a file with none at all ranks too, and ties go by path.
  assert.deepEqual(texts(rank(page), '.fx-rank-score'), ['0', '0', '5', '9']);
  assert.deepEqual(texts(rank(page), '.fx-rank-link').map(text => text?.split(/\.(ts|md)/)[0]), ['README', 'main', 'engine', 'util']);
});

test('a folder ranks only its own files, under its breadcrumbs, and pages past ten', () => {
  const many = Array.from({ length: 12 }, (_, index) => file(`lib/f${index + 1}.ts`, 30 - index));
  const inspection = details({ files: [...files, ...many], hotspots: { complexity: [...many.map(entry => entry.path), 'src/main.ts'], missedLines: [] } });
  const page = render(inspection, {}, settingsFor(), 'lib');
  assert.deepEqual(texts(page, '.fx-breadcrumbs li'), ['repo', 'lib']);
  const list = rank(page).querySelector<HTMLOListElement>('ol')!;
  assert.equal(list.children.length, 10);
  const pages = page.querySelector<HTMLElement>('nav[aria-label="Ranking pages"]')!;
  assert.equal(pages.hidden, false);
  assert.equal(pages.querySelector('.fx-note')?.textContent, '1 of 2');
  pages.querySelectorAll('button')[1]!.click();
  assert.equal(list.start, 11);
  assert.deepEqual(texts(list, '.fx-rank-score'), ['20', '19']);
  pages.querySelectorAll('button')[0]!.click();
  assert.equal(list.start, 1);
});

const diagnostics: InspectionDetails['diagnostics'] = [
  { operation: 'parse', state: 'failed', message: 'Unexpected token', path: 'src/main.ts' },
  { operation: 'parse', state: 'partial', message: 'Recovered from an error', path: 'vendor/lib.js' },
  { operation: 'coverage', state: 'blocked', message: 'No lcov report found' },
];

test('diagnostics list what the analysis could not do, with links to the files the inspection holds', () => {
  const view = diagnosticsView(details({}, { diagnostics }), navigation());
  assert.equal(view.querySelector('.fx-results')?.textContent, '3 diagnostics');
  const items = [...view.querySelectorAll('.fx-event-list > li')];
  assert.deepEqual(items.map(item => item.querySelector('.fx-path')?.textContent), ['parse', 'parse', 'coverage']);
  assert.deepEqual(texts(view, '.fx-state'), ['Failed', 'Partial', 'Blocked']);
  assert.equal(items[0]!.querySelector<HTMLElement>('.fx-state')!.dataset.state, 'failed');
  assert.equal(items[0]!.querySelector('a')?.getAttribute('href'), '#metrics?directory=src&file=src/main.ts');
  assert.equal(items[1]!.querySelector('a'), null);
  assert.equal(items[1]!.querySelectorAll('code.fx-path')[1]?.textContent, 'vendor/lib.js');
  assert.equal(items[2]!.querySelectorAll('code').length, 1);
  assert.deepEqual(texts(view.querySelector('select')!, 'option'), ['All operations', 'coverage', 'parse']);
  assert.equal(view.querySelector<HTMLElement>('nav[aria-label="Diagnostic pages"]')!.hidden, true);
});

test('the search, the operation and the state narrow the diagnostics, and nothing left says so', () => {
  const view = diagnosticsView(details({}, { diagnostics }), navigation());
  const [operation, state] = [...view.querySelectorAll('select')];
  assert.deepEqual(texts(state!, 'option'), ['All states', 'Blocked', 'Failed', 'Partial']);
  operation!.value = 'parse';
  operation!.dispatchEvent(new Event('change'));
  assert.equal(view.querySelector('.fx-results')?.textContent, '2 diagnostics');
  state!.value = 'partial';
  state!.dispatchEvent(new Event('change'));
  assert.deepEqual(texts(view, '.fx-event-list p'), ['Recovered from an error']);
  const search = view.querySelector<HTMLInputElement>('input[type="search"]')!;
  search.value = 'VENDOR';
  search.dispatchEvent(new Event('input'));
  assert.equal(view.querySelector('.fx-results')?.textContent, '1 diagnostic');
  search.value = 'lcov';
  search.dispatchEvent(new Event('input'));
  assert.equal(view.querySelector('.fx-results')?.textContent, 'No diagnostics match these filters.');
  assert.equal(view.querySelectorAll('.fx-event-list > li').length, 0);
});

test('a file’s diagnostics name the file and link back to all of them', () => {
  const view = diagnosticsView(details({}, { diagnostics }), navigation({ file: 'src/main.ts' }));
  assert.equal(view.querySelector('.fx-file-heading code')?.textContent, 'src/main.ts');
  assert.equal(view.querySelector('.fx-file-heading a')?.getAttribute('href'), '#diagnostics');
  assert.equal(view.querySelector('.fx-results')?.textContent, '1 diagnostic');
  const none = diagnosticsView(details({}, { diagnostics }), navigation({ file: 'src/clean.ts' }));
  assert.equal(none.querySelector('.fx-note')?.textContent, 'No analysis diagnostics for this file.');
});

test('more than a page of diagnostics pages through them', () => {
  const many = Array.from({ length: 55 }, (_, index) => ({ operation: 'parse', state: 'failed' as const, message: `Error ${index + 1}` }));
  const view = diagnosticsView(details({}, { diagnostics: many }), navigation());
  const pages = view.querySelector<HTMLElement>('nav[aria-label="Diagnostic pages"]')!;
  assert.equal(pages.hidden, false);
  assert.equal(view.querySelectorAll('.fx-event-list > li').length, 50);
  pages.querySelectorAll('button')[1]!.click();
  assert.deepEqual(texts(view, '.fx-event-list p'), ['Error 51', 'Error 52', 'Error 53', 'Error 54', 'Error 55']);
  pages.querySelectorAll('button')[0]!.click();
  assert.equal(view.querySelectorAll('.fx-event-list > li').length, 50);
});
