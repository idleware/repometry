import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { fileMetricsSchema } from '@repometry/report/internal/json/wire/file-metrics-model.js';
import type { FileMetricsReport } from '@repometry/report/internal/json/wire/file-metrics-model.js';
import type { InspectionDetails } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import { columnMenu, tableColumns } from '@repometry/report/internal/html/app/viewer-columns.js';
import type { Directory, LinkOptions, Metrics, Navigation, Preferences, View } from '@repometry/report/internal/html/app/viewer-inspection.js';
import { useDetails } from '@repometry/report/internal/html/app/viewer-inspection.js';
import { metricsView } from '@repometry/report/internal/html/app/viewer-metrics-view.js';
import { markSort, metricsRow, sortableTable, unreadRow } from '@repometry/report/internal/html/app/viewer-table-cells.js';
import type { RowContext } from '@repometry/report/internal/html/app/viewer-table-cells.js';

function href(view: View, options: LinkOptions = {}): string {
  const query = Object.entries(options).filter(([, value]) => value !== undefined && value !== '').map(([key, value]) => `${key}=${value}`).join('&');
  return `#${view}${query ? `?${query}` : ''}`;
}

function navigation(extra: Partial<Navigation> = {}): Navigation {
  return { directory: '', file: '', href, ...extra };
}

const settingsFor = (mode = 'list'): Preferences => ({ mode, sort: 0, ascending: true, hotspot: 'complexity', columns: new Map(), unanalysed: false });

function file(path: string, extra: Partial<Metrics> = {}): Metrics {
  return { path, lines: 10, bytes: 100, functions: 1, complexity: { sum: 2, maximum: 2, measuredFunctions: 1 }, lineCoverage: { covered: 5, total: 10 },
    diagnosticCount: 0, language: 0, quality: { codeLines: 8, cognitiveComplexity: 1, maintainability: { smells: 0, effortMinutes: 0 } }, ...extra };
}

const files: Metrics[] = [
  file('src/a.ts', { complexity: { sum: 9, maximum: 9, measuredFunctions: 2 }, quality: { codeLines: 30, cognitiveComplexity: 4,
    duplication: { duplicatedLines: 3, codeLines: 30 }, maintainability: { smells: 1, effortMinutes: 20 } } }),
  file('src/b.ts', { complexity: { sum: 4, maximum: 4, measuredFunctions: 1 } }),
  file('src/deep/c.py', { language: 1, complexity: null, lineCoverage: null }),
  file('docs/readme.md', { analysed: false, complexity: null, functions: null, lineCoverage: null, quality: undefined, language: undefined }),
  file('package-lock.json', { analysed: false, complexity: null, functions: null, lineCoverage: null, quality: undefined, language: undefined }),
];

const folder = (path: string, entries: readonly Metrics[]): Directory => ({
  path, files: entries.length, lines: entries.length * 10, bytes: entries.length * 100, functions: 3, complexity: { sum: 13, maximum: 9, measuredFunctions: 3 },
  lineCoverage: { covered: 10, total: 20 }, diagnosticCount: 0, sizeMeasuredFiles: entries.length, coverageMeasuredFiles: 2,
  quality: { codeLines: 46, cognitiveComplexity: 6, churn: 3, duplication: { duplicatedLines: 3, codeLines: 46 }, maintainability: { smells: 1, effortMinutes: 20 } },
});

function details(extra: Partial<InspectionDetails> = {}, metrics: Partial<FileMetricsReport> = {}, entries: Metrics[] = files): InspectionDetails {
  const under = (path: string) => entries.filter(entry => entry.path.startsWith(`${path}/`));
  return {
    metrics: { schema: fileMetricsSchema, subject: { kind: 'commit', id: 'a'.repeat(40) }, generatedAt: '2026-11-01T00:00:00Z',
      status: 'complete', scope: { files: entries.length, parsed: 3 }, files: entries,
      directories: [folder('', entries), folder('src', under('src')), folder('src/deep', under('src/deep')), folder('docs', under('docs'))],
      unassignedDiagnostics: 0, hotspots: { complexity: [], missedLines: [] },
      languages: [{ id: 'typescript', label: 'TypeScript', color: '#3178c6', analysed: true }, { id: 'python', label: 'Python', color: '#3572a5', analysed: true }],
      ...metrics },
    functions: [], diagnostics: [], findings: [], ...extra,
  };
}

function render(inspection: InspectionDetails, nav: Partial<Navigation> = {}, settings = settingsFor(), directory = '', selected?: Metrics) {
  useDetails(inspection);
  const view = metricsView(inspection, navigation(nav), settings, directory, selected);
  document.body.append(view);
  return view;
}

const texts = (root: ParentNode, selector: string) => [...root.querySelectorAll(selector)].map(node => node.textContent?.trim());
const visibleHeaders = (view: HTMLElement) => [...view.querySelectorAll<HTMLElement>('thead th')].filter(th => !th.hidden).map(th => th.textContent);
const rowNames = (view: HTMLElement) => [...view.querySelectorAll('tbody tr')].map(row =>
  row.querySelector('.fx-entry')?.getAttribute('title') ?? row.querySelector('.fx-entry, button')?.textContent);
const header = (view: HTMLElement, label: string) =>
  [...view.querySelectorAll<HTMLButtonElement>('thead .fx-sort')].find(button => button.textContent === label)!;
const result = (view: HTMLElement) => view.querySelector('.fx-results')!.textContent;
const segment = (view: HTMLElement, name: string) =>
  [...view.querySelectorAll<HTMLButtonElement>('[aria-label="Group by"] button')].find(button => button.textContent === name)!;

beforeEach(() => resetDom('http://localhost/#metrics'));

test('a small codebase lists its files flat, the read ones first and the ignored ones folded at the end', () => {
  const view = render(details());
  assert.equal(segment(view, 'Files').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(rowNames(view), ['src/a.ts', 'src/b.ts', 'src/deep/c.py', '1 lockfile and 1 file ignored']);
  // In the flat list the folder is context and the name is the subject.
  const name = view.querySelector('tbody .fx-entry')!;
  assert.equal(name.getAttribute('href'), '#metrics?directory=src&file=src/a.ts&group=files');
  assert.equal(name.querySelector('.fx-entry-folder')?.textContent, 'src/');
  assert.equal(name.querySelector('.fx-entry-name')?.textContent, 'a.ts');
  // The count covers the folded entries too.
  assert.equal(result(view), '5 files');
  const fold = view.querySelector<HTMLButtonElement>('.fx-unread-toggle')!;
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  fold.click();
  assert.deepEqual(rowNames(view).slice(3), ['1 lockfile and 1 file ignored', 'docs/readme.md', 'package-lock.json']);
  assert.equal(view.querySelector('.fx-unread-toggle')?.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(texts(view, 'tbody .fx-entry-tag'), ['Lockfile']);
  view.querySelector<HTMLButtonElement>('.fx-unread-toggle')!.click();
  assert.equal(view.querySelectorAll('tbody tr').length, 4);
});

test('the table opens with the columns the folder can fill, and its note explains dashes and effort', () => {
  const view = render(details());
  assert.deepEqual(visibleHeaders(view), ['Path', 'Code lines', 'Size', 'Peak cyclomatic', 'Cognitive complexity', 'Line coverage', 'Duplication',
    'Remediation time']);
  const first = view.querySelector('tbody tr')!;
  assert.deepEqual(texts(first, 'td'), ['30', '100 B', '9', '4', '50%', '10%', '20 min']);
  assert.equal(first.querySelectorAll<HTMLElement>('td')[5]!.title, '3 of 30 code lines');
  // A measured zero is marked as one.
  assert.ok(view.querySelectorAll('tbody tr')[1]!.querySelectorAll('td')[6]!.classList.contains('fx-zero'));
  assert.equal(view.querySelector('.fx-pager + .fx-note, .fx-main > .fx-note:last-child')?.textContent,
    'A dash marks an unavailable measurement. Totals include measured files. Remediation time is assigned to each finding’s primary file.');
  assert.deepEqual(texts(view, '.fx-columns .fx-column-toggle'), ['Code lines', 'Physical lines', 'Size', 'Functions', 'Peak cyclomatic',
    'Cognitive complexity', 'Line coverage', 'Duplication', 'Remediation time', 'Diagnostics']);
});

test('a column header sorts worst first, a second click reverses it, and the path sorts by name', () => {
  const settings = settingsFor();
  const view = render(details(), {}, settings);
  header(view, 'Peak cyclomatic').click();
  assert.deepEqual(rowNames(view).slice(0, 3), ['src/a.ts', 'src/b.ts', 'src/deep/c.py']);
  const th = header(view, 'Peak cyclomatic').parentElement!;
  assert.equal(th.getAttribute('aria-sort'), 'descending');
  assert.equal(header(view, 'Path').parentElement!.hasAttribute('aria-sort'), false);
  header(view, 'Peak cyclomatic').click();
  // Unmeasured stays last whichever way the column sorts.
  assert.deepEqual(rowNames(view).slice(0, 3), ['src/b.ts', 'src/a.ts', 'src/deep/c.py']);
  assert.equal(th.getAttribute('aria-sort'), 'ascending');
  header(view, 'Path').click();
  assert.equal(header(view, 'Path').parentElement!.getAttribute('aria-sort'), 'ascending');
  assert.deepEqual([settings.sort, settings.ascending], [0, true]);
});

test('the Columns menu shows and hides a column, and a sort by a hidden column falls back to the path', () => {
  const settings = settingsFor();
  const view = render(details(), {}, settings);
  header(view, 'Size').click();
  const toggle = (label: string) => [...view.querySelectorAll<HTMLLabelElement>('.fx-columns .fx-column-toggle')]
    .find(item => item.textContent === label)!.querySelector('input')!;
  toggle('Size').checked = false;
  toggle('Size').dispatchEvent(new Event('change'));
  assert.ok(!visibleHeaders(view).includes('Size'));
  assert.equal(view.querySelector('tbody tr')!.querySelectorAll('td').length, 6);
  assert.deepEqual([settings.sort, settings.ascending], [0, true]);
  assert.equal(header(view, 'Path').parentElement!.getAttribute('aria-sort'), 'ascending');
  toggle('Functions').checked = true;
  toggle('Functions').dispatchEvent(new Event('change'));
  assert.ok(visibleHeaders(view).includes('Functions'));
  // The choices outlive the view: the next one opens with them.
  const again = render(details(), {}, settings);
  assert.deepEqual(visibleHeaders(again), ['Path', 'Code lines', 'Functions', 'Peak cyclomatic', 'Cognitive complexity', 'Line coverage',
    'Duplication', 'Remediation time']);
});

test('the Columns menu closes on Escape and on a click elsewhere', () => {
  const view = render(details());
  const menu = view.querySelector<HTMLDetailsElement>('details.fx-columns')!;
  menu.open = true;
  menu.dispatchEvent(new Event('toggle'));
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  assert.equal(menu.open, true);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(menu.open, false);
  menu.open = true;
  menu.dispatchEvent(new Event('toggle'));
  menu.querySelector('input')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  assert.equal(menu.open, true);
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  assert.equal(menu.open, false);
});

test('the folder trail takes no space at the root, so the tools sit right under the title', () => {
  const trail = (view: HTMLElement) => view.querySelector('.fx-breadcrumbs')!.parentElement!;
  assert.equal(trail(render(details(), {}, settingsFor('tree'))).hidden, true);
  assert.equal(trail(render(details(), {}, settingsFor('tree'), 'src')).hidden, false);
});

test('grouped by folders, a folder lists its subfolders with their file counts, then its files', () => {
  const settings = settingsFor('tree');
  const view = render(details(), {}, settings, 'src');
  assert.equal(segment(view, 'Folders').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(rowNames(view), ['src/deep', 'src/a.ts', 'src/b.ts']);
  const deep = view.querySelector('tbody tr')!;
  assert.equal(deep.querySelector('.fx-entry')?.getAttribute('href'), '#metrics?directory=src/deep&group=folders');
  assert.equal(deep.querySelector('.fx-entry')?.textContent, 'deep');
  assert.ok(deep.querySelector('.fx-folder-icon'));
  assert.equal(deep.querySelector('.fx-entry-count')?.textContent, '1');
  assert.equal(result(view), '3 entries');
  assert.deepEqual(texts(view, '.fx-breadcrumbs li'), ['repo', 'src']);
  assert.equal(view.querySelector('.fx-breadcrumbs a')?.getAttribute('href'), '#metrics?group=folders');
  assert.equal(view.querySelector('aside h2')?.textContent, 'src');
  segment(view, 'Files').click();
  assert.equal(settings.mode, 'list');
  assert.equal(location.hash, '#metrics?directory=src&group=files');
  assert.deepEqual(rowNames(view), ['src/a.ts', 'src/b.ts', 'src/deep/c.py']);
  segment(view, 'Folders').click();
  assert.equal(settings.mode, 'tree');
});

test('a query narrows the list, folders total what passed, and the side panel says how much was selected', () => {
  const view = render(details(), { query: 'lang:TypeScript', group: 'folders' });
  assert.deepEqual(texts(view, '.qf-chips .qf-chip-value'), ['TypeScript']);
  assert.deepEqual(rowNames(view), ['src']);
  assert.equal(view.querySelector('tbody .fx-entry-count')?.textContent, '2');
  assert.equal(result(view), '1 entry · 2 of 5 files selected');
  const aside = view.querySelector('aside')!;
  assert.equal(aside.getAttribute('aria-label'), 'Selection totals');
  assert.equal(aside.querySelector('.fx-aside-selection')?.textContent, '2 of 5 files selected');
});

test('typed text filters the list and nothing left says so; the address keeps the query', () => {
  const view = render(details(), { group: 'files' });
  const input = view.querySelector<HTMLInputElement>('input[aria-label="Filter files"]')!;
  input.value = 'deep';
  input.dispatchEvent(new Event('input'));
  assert.deepEqual(rowNames(view), ['src/deep/c.py']);
  assert.equal(result(view), '1 of 5 files');
  input.value = 'nothing-like-this';
  input.dispatchEvent(new Event('input'));
  assert.equal(view.querySelectorAll('tbody tr').length, 0);
  assert.equal(result(view), 'No files match this selection.');
  assert.equal(view.querySelector<HTMLElement>('.fx-table-scroll')!.hidden, true);
  input.value = 'b.ts';
  input.dispatchEvent(new Event('input'));
  // Escape closes the suggestions; Enter then makes a chip of the typed path.
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  assert.equal(input.value, '');
  assert.deepEqual(rowNames(view), ['src/b.ts']);
  assert.equal(location.hash, '#metrics?query=b.ts&group=files');
});

test('a language chip adds its language to the query', () => {
  const view = render(details(), { group: 'files' });
  const chips = [...view.querySelectorAll<HTMLElement>('.fx-language-legend [aria-pressed], .fx-language-legend button')];
  const python = chips.find(chip => chip.textContent?.includes('Python'))!;
  python.click();
  assert.deepEqual(rowNames(view), ['src/deep/c.py']);
  assert.match(location.hash, /^#metrics\?query=lang:Python&group=files$/);
});

test('components group their files; a component opens as a filter, the rest stay a label', () => {
  const components = [{ component: { name: 'core', pathGlobs: ['src/*.ts'] }, paths: ['src/a.ts', 'src/b.ts'] }];
  const settings = settingsFor();
  const view = render(details({ components }), { group: 'components' }, settings);
  assert.equal(header(view, 'Component').textContent, 'Component');
  assert.deepEqual(rowNames(view).slice(0, 2), ['core', 'Not in a component']);
  const other = view.querySelectorAll('tbody tr')[1]!.querySelector('.fx-entry')!;
  assert.equal(other.tagName, 'SPAN');
  assert.ok(other.classList.contains('fx-entry-muted'));
  assert.equal(result(view), '2 components');
  view.querySelector<HTMLButtonElement>('tbody button.fx-entry')!.click();
  assert.equal(settings.mode, 'list');
  assert.equal(segment(view, 'Files').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(rowNames(view), ['src/a.ts', 'src/b.ts']);
  assert.equal(location.hash, '#metrics?query=component:core&group=files');
  assert.equal(header(view, 'Path').textContent, 'Path');
});

test('without components the grouping explains how to define them', () => {
  const view = render(details(), { group: 'components' });
  const hint = view.querySelector<HTMLElement>('.fx-hint')!;
  assert.equal(hint.hidden, false);
  assert.equal(hint.textContent, 'No components are defined for this repository. Set the components key in repometry.config.json to compare groups of paths here.');
  assert.equal(view.querySelector<HTMLElement>('.fx-pager')!.hidden, true);
  assert.equal(view.querySelector<HTMLElement>('.fx-table-scroll')!.hidden, true);
  segment(view, 'Files').click();
  assert.equal(hint.hidden, true);
});

test('more than a page of files pages through them and counts each page', () => {
  const many = Array.from({ length: 60 }, (_, index) => file(`src/f${index + 1}.ts`));
  const view = render(details({}, {}, many));
  const pages = view.querySelector<HTMLElement>('nav[aria-label="File pages"]')!;
  assert.equal(pages.hidden, false);
  assert.equal(result(view), '1–50 of 60 files');
  pages.querySelectorAll('button')[1]!.click();
  assert.equal(result(view), '51–60 of 60 files');
  assert.equal(rowNames(view)[0], 'src/f51.ts');
  pages.querySelectorAll('button')[0]!.click();
  assert.equal(rowNames(view)[0], 'src/f1.ts');
});

test('an open file is marked in the list, and its details keep the query in their links', () => {
  const selected = files[1]!;
  const view = render(details(), { query: 'lang:TypeScript', group: 'files', file: selected.path }, settingsFor(), 'src', selected);
  const row = view.querySelector('tbody tr[data-selected]')!;
  assert.equal(row.querySelector('.fx-entry')?.getAttribute('title'), 'src/b.ts');
  assert.equal(row.querySelector('.fx-entry')?.getAttribute('aria-current'), 'true');
  const aside = view.querySelector('aside.fx-file')!;
  assert.equal(aside.querySelector('h2')?.textContent, 'b.ts');
  assert.equal(aside.querySelector('.fx-close')?.getAttribute('href'), '#metrics?directory=src&query=lang:TypeScript&group=files');
  view.querySelector<HTMLButtonElement>('.fx-unread-toggle')?.click();
  const input = view.querySelector<HTMLInputElement>('input[aria-label="Filter files"]')!;
  input.value = 'a';
  input.dispatchEvent(new Event('input'));
  assert.equal(location.hash, '#metrics?directory=src&file=src/b.ts&query=lang:TypeScript&group=files');
});

test('a row names a folder, a lockfile and a component as each is, and marks a partial total', () => {
  const columns = tableColumns();
  const visible = columns.filter(column => ['Code lines', 'Duplication'].includes(column.label));
  const context: RowContext = { group: 'folders', columns: visible, linkTo: options => href('metrics', options) };
  const partial = metricsRow({ entry: folder('src', files.slice(0, 2)), kind: 'folder', files: [files[0]!, { ...files[1]!, quality: {} }] }, context);
  assert.deepEqual([...partial.querySelectorAll<HTMLElement>('td')].map(cell => [cell.textContent, cell.title, cell.classList.contains('fx-partial')]),
    [['46', 'Measured in 1 of 2 files', true], ['6.5%', 'Measured in 1 of 2 files', true]]);
  const lock = metricsRow({ entry: files[4]!, kind: 'file' }, context);
  // Grouped by folders a file shows its name alone.
  assert.equal(lock.querySelector('.fx-entry')?.textContent, 'package-lock.json');
  assert.equal(lock.querySelector('.fx-entry-tag')?.textContent, 'Lockfile');
  assert.equal(lock.querySelector<HTMLElement>('.fx-file-icon')!.style.color, 'var(--lockfile)');
  let opened = 0;
  const component = metricsRow({ entry: folder('core', files.slice(0, 2)), kind: 'component' }, { ...context, group: 'components' }, () => opened++);
  const button = component.querySelector<HTMLButtonElement>('button.fx-entry')!;
  assert.equal(button.hasAttribute('title'), false);
  assert.ok(button.querySelector('.fx-component-icon'));
  button.click();
  assert.equal(opened, 1);
});

test('the fold names what it holds as people say it', () => {
  const rows = [{ entry: files[3]!, kind: 'file' as const }, { entry: files[4]!, kind: 'file' as const },
    { entry: { ...files[4]!, path: 'web/yarn.lock' }, kind: 'file' as const }, { entry: folder('docs', []), kind: 'folder' as const }];
  let toggled = 0;
  const row = unreadRow(rows, 4, false, () => toggled++);
  const cell = row.querySelector('td')!;
  assert.equal(cell.colSpan, 4);
  assert.equal(cell.textContent, '2 lockfiles, 1 file and 1 folder ignored');
  cell.querySelector('button')!.click();
  assert.equal(toggled, 1);
  assert.equal(unreadRow([{ entry: folder('docs', []), kind: 'folder' }], 1, true, () => {}).textContent, '1 folder ignored');
});

test('a sortable table aligns figures right, and marks only the visible columns and the sorted one', () => {
  const settings = { sort: 1, ascending: false };
  let sorted = 0;
  const table = sortableTable([{ label: 'Name' }, { label: 'Score', ascending: true }, { label: 'Kind', numeric: false }], settings, () => sorted++);
  assert.deepEqual(table.headers.map(th => th.className), ['', 'numeric', '']);
  markSort(table.headers, index => index !== 2, settings);
  assert.deepEqual(table.headers.map(th => [th.hidden, th.getAttribute('aria-sort')]), [[false, null], [false, 'descending'], [true, null]]);
  table.headers[2]!.querySelector('button')!.click();
  // A column opens the way it says it sorts first; the first column opens ascending.
  assert.deepEqual(settings, { sort: 2, ascending: false });
  table.headers[1]!.querySelector('button')!.click();
  assert.deepEqual(settings, { sort: 1, ascending: true });
  table.headers[0]!.querySelector('button')!.click();
  assert.deepEqual(settings, { sort: 0, ascending: true });
  assert.equal(sorted, 3);
});

test('physical lines open where ignored files have no sizes, and other plugins’ metrics join the columns', () => {
  const unsized = files.map(({ bytes: _, ...entry }) => entry);
  const inspection = details({}, {
    catalog: [
      { id: 'repometry.lcov-branch-coverage/v1', label: 'Branch coverage', short: 'Branches', unit: 'ratio', scope: 'file', aggregate: 'sum', better: 'higher',
        group: 'Coverage', ratio: { of: 'repometry.lcov-covered-branches/v1', over: 'repometry.lcov-coverable-branches/v1' } },
      { id: 'repometry.lcov-covered-branches/v1', label: 'Covered branches', unit: 'count', scope: 'file', aggregate: 'sum', better: 'higher', group: 'Coverage' },
      { id: 'repometry.lcov-coverable-branches/v1', label: 'Measured branches', unit: 'count', scope: 'file', aggregate: 'sum', better: 'none', group: 'Coverage' },
      { id: 'acme.todo-count/v1', label: 'TODO comments', short: 'TODOs', unit: 'count', scope: 'file', aggregate: 'sum', better: 'lower' },
    ],
  }, unsized.map(entry => entry.path === 'src/a.ts' ? { ...entry, values: { 1: 1, 2: 4, 3: 7 } } : entry));
  const view = render(inspection);
  // Another plugin's metric opens shown; Repometry's branch coverage waits in the menu, beside line coverage.
  assert.deepEqual(visibleHeaders(view), ['Path', 'Code lines', 'Physical lines', 'Peak cyclomatic', 'Cognitive complexity', 'Line coverage',
    'Duplication', 'Remediation time', 'TODOs']);
  const branches = [...view.querySelectorAll<HTMLLabelElement>('.fx-columns .fx-column-toggle')].find(item => item.textContent === 'Branches')!
    .querySelector('input')!;
  branches.checked = true;
  branches.dispatchEvent(new Event('change'));
  assert.equal(visibleHeaders(view)[6], 'Branches');
  assert.deepEqual(texts(view.querySelector('tbody tr')!, 'td').slice(-4, -3), ['25%']);
  assert.equal(texts(view.querySelector('tbody tr')!, 'td').at(-1), '7');
  header(view, 'TODOs').click();
  assert.equal(header(view, 'TODOs').parentElement!.getAttribute('aria-sort'), 'descending');
  assert.equal(rowNames(view)[0], 'src/a.ts');
  // A column nothing in the scope can fill is not offered at all.
  const { menu } = columnMenu(tableColumns(), settingsFor(), { totals: { ...folder('', []), bytes: undefined, quality: {} }, files: [] }, () => {});
  assert.ok(!texts(menu, '.fx-column-toggle').includes('Size'));
  assert.ok(!texts(menu, '.fx-column-toggle').includes('Code lines'));
});
