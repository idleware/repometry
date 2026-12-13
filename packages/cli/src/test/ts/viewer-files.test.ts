import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Finding } from '@repometry/report/internal/json/wire/domain-types.js';
import { fileMetricsSchema } from '@repometry/report/internal/json/wire/file-metrics-model.js';
import type { FileMetricsReport } from '@repometry/report/internal/json/wire/file-metrics-model.js';
import type { InspectionDetails } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import type { MetricDescriptor } from '@repometry/report/internal/json/wire/summary-model.js';
import { directorySummary, fileDetails } from '@repometry/report/internal/html/app/viewer-file-aside.js';
import { renderFileView } from '@repometry/report/internal/html/app/viewer-files.js';
import { fileView } from '@repometry/report/internal/html/app/viewer-file-source.js';
import type { Directory, LinkOptions, Metrics, Navigation, View } from '@repometry/report/internal/html/app/viewer-inspection.js';
import { useDetails } from '@repometry/report/internal/html/app/viewer-inspection.js';

function href(view: View, options: LinkOptions = {}): string {
  const query = Object.entries(options).filter(([, value]) => value !== undefined && value !== '').map(([key, value]) => `${key}=${value}`).join('&');
  return `#${view}${query ? `?${query}` : ''}`;
}

function navigation(extra: Partial<Navigation> = {}): Navigation {
  return { directory: '', file: '', href, ...extra };
}

/** Branch coverage, read through the covered and measured counts it is made of, and one plugin metric. */
const catalog: MetricDescriptor[] = [
  { id: 'repometry.lcov-branch-coverage/v1', label: 'Branch coverage', unit: 'ratio', scope: 'file', aggregate: 'sum', better: 'higher',
    group: 'Coverage', ratio: { of: 'repometry.lcov-covered-branches/v1', over: 'repometry.lcov-coverable-branches/v1' } },
  { id: 'repometry.lcov-covered-branches/v1', label: 'Covered branches', unit: 'count', scope: 'file', aggregate: 'sum', better: 'higher', group: 'Coverage' },
  { id: 'repometry.lcov-coverable-branches/v1', label: 'Measured branches', unit: 'count', scope: 'file', aggregate: 'sum', better: 'none', group: 'Coverage' },
  { id: 'acme.todo-count/v1', label: 'TODO comments', short: 'TODOs', unit: 'count', scope: 'file', aggregate: 'sum', better: 'lower' },
];

const main: Metrics = {
  path: 'src/app/main.ts', lines: 12, bytes: 2048, functions: 3, complexity: { sum: 9, maximum: 12, measuredFunctions: 3 },
  lineCoverage: { covered: 3, total: 4 }, diagnosticCount: 2, language: 0, values: { 1: 3, 2: 4, 3: 2 },
  quality: { codeLines: 10, commentLines: 2, classes: 1, cognitiveComplexity: 7, churn: 5, duplication: { duplicatedLines: 2, codeLines: 10 },
    maintainability: { smells: 1, effortMinutes: 45 } },
};
const bare: Metrics = { path: 'src/app/bare.ts', lines: 3, functions: 0, complexity: null, lineCoverage: null, diagnosticCount: 0, language: 0 };
const notes: Metrics = { path: 'docs/notes.md', lines: 4, functions: null, complexity: null, lineCoverage: null, diagnosticCount: 0, analysed: false };

const source = ['// The app', 'const a = 1;', 'export function run() {', '  return a;', '}', '', 'export const later = () => {',
  '  return 2;', '};', 'run();', 'later();', ''].join('\n');

const findings: Finding[] = [
  { tool: 'eslint', rule: 'no-magic', category: 'lint', level: 'low', message: 'Magic number', path: 'src/app/main.ts', line: 2, endLine: 2 },
  { tool: 'repometry', rule: 'dup', category: 'duplication', level: 'medium', message: 'Repeated block', path: 'src/other.ts', line: 1,
    endLine: 3, related: [{ path: 'src/app/main.ts', line: 7, endLine: 9 }] },
  { tool: 'eslint', rule: 'elsewhere', category: 'lint', level: 'low', message: 'Not here', path: 'src/app/bare.ts', line: 1, endLine: 1 },
];

function details(extra: Partial<InspectionDetails> = {}, metrics: Partial<FileMetricsReport> = {}): InspectionDetails {
  const files = [main, bare, notes];
  return {
    metrics: { schema: fileMetricsSchema, subject: { kind: 'commit', id: 'a'.repeat(40) }, generatedAt: '2026-11-01T00:00:00Z',
      status: 'complete', scope: { files: 3, parsed: 2 }, files, directories: [], unassignedDiagnostics: 0,
      hotspots: { complexity: ['src/app/main.ts'], missedLines: [] }, catalog,
      languages: [{ id: 'typescript', label: 'TypeScript', color: '#3178c6', analysed: true, syntax: { keywords: ['const', 'return', 'export', 'function'], lineComments: ['//'] } }],
      churnWindow: { endingAt: '2026-11-01T00:00:00Z', commits: 40, shallow: false, capReached: false, lookbackDays: 30, maxCommits: 1000 },
      ...metrics },
    functions: [
      { name: 'run', path: 'src/app/main.ts', line: 3, complexity: 12 },
      { name: '(anonymous)', path: 'src/app/main.ts', line: 7, complexity: 5 },
      { name: 'generated', path: 'src/app/main.ts', line: null, complexity: 1 },
      { name: 'other', path: 'src/other.ts', line: 1, complexity: 30 },
    ],
    diagnostics: [], findings, ...extra,
  };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const texts = (root: ParentNode, selector: string) => [...root.querySelectorAll(selector)].map(node => node.textContent?.trim());
const factsOf = (root: ParentNode) => Object.fromEntries([...root.querySelectorAll('dl.fx-kv > div')]
  .map(pair => [pair.querySelector('dt')!.textContent, [...pair.querySelectorAll('dd')].map(value => value.textContent).join(' | ')]));

const scrolled: string[] = [];
beforeEach(() => {
  resetDom('http://localhost/#metrics');
  scrolled.length = 0;
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { scrolled.push(this.id); };
});

function openFile(nav: Partial<Navigation>, inspection = details()) {
  const container = document.createElement('section');
  document.body.append(container);
  renderFileView(container, 'metrics', inspection, navigation({ file: main.path, directory: 'src/app', source: async () => source, ...nav }));
  return container;
}

test('an open file names itself, its language and size, and waits for its source', () => {
  const page = openFile({ sourcePage: (path, line) => ({ href: `https://forge.test/${path}${line ? `#L${line}` : ''}`, provider: 'Forge' }) });
  const name = page.querySelector<HTMLElement>('.fx-source-path')!;
  assert.equal(name.textContent, 'main.ts');
  assert.equal(name.title, 'src/app/main.ts');
  assert.equal(page.querySelector('.fx-source-meta')?.textContent, 'TypeScript · 12 lines · View on Forge');
  assert.equal(page.querySelector('.fx-source-forge')?.getAttribute('href'), 'https://forge.test/src/app/main.ts');
  assert.equal(page.querySelector('.fx-source-wait')?.textContent, 'Loading source…');
  assert.deepEqual(texts(page, '.fx-breadcrumbs li'), ['repo', 'src', 'app']);
  assert.equal(page.querySelector('.fx-breadcrumbs a')?.getAttribute('href'), '#metrics');
});

test('a one-line file says it has one line', () => {
  const page = openFile({}, details({}, { files: [{ ...main, lines: 1 }, bare, notes] }));
  assert.equal(page.querySelector('.fx-source-meta')?.textContent, 'TypeScript · 1 line');
});

test('the source shows numbered, highlighted lines with complexity, and the findings that mark them', async () => {
  const page = openFile({});
  await settle();
  const code = page.querySelector<HTMLElement>('.src')!;
  assert.equal(code.getAttribute('aria-label'), 'Source of src/app/main.ts');
  assert.equal(code.dataset.layer, 'issues');
  // The last line break ends the last line; it opens no empty one.
  assert.equal(code.querySelectorAll('.src-line').length, 11);
  assert.ok(code.querySelector('#L1')!.classList.contains('src-first'));
  assert.ok(code.querySelector('#L11')!.classList.contains('src-last'));
  assert.equal(code.querySelector('#L2 .tok-k')?.textContent, 'const');
  assert.equal(code.querySelector('#L1 .tok-c')?.textContent, '// The app');
  // A function's first line carries its complexity in its band.
  const badge = code.querySelector<HTMLElement>('#L3 .src-complexity')!;
  assert.equal(badge.textContent, '12');
  assert.ok(badge.classList.contains('src-band-2'));
  assert.equal(badge.title, 'Cyclomatic complexity 12');
  assert.ok(code.querySelector('#L7 .src-complexity.src-band-1'));
  // A finding marks its own line, or the line a related place names; another file's finding stays away.
  assert.deepEqual([...code.querySelectorAll('.src-flagged')].map(row => row.id), ['L2', 'L7']);
  assert.deepEqual(texts(code, '.src-note'), ['no-magicMagic number', 'dupRepeated block']);
  assert.ok(code.querySelector('#L2 + .src-note.src-note-low'));
});

test('a chosen line goes into the address and the forge link, and a linked line is brought into view', async () => {
  const page = openFile({ line: 4, query: 'lang:typescript', group: 'files',
    sourcePage: (path, line) => ({ href: `https://forge.test/${path}${line ? `#L${line}` : ''}`, provider: 'Forge' }) });
  assert.equal(page.querySelector('.fx-source-forge')?.getAttribute('href'), 'https://forge.test/src/app/main.ts#L4');
  await settle();
  assert.deepEqual(scrolled, ['L4']);
  assert.ok(page.querySelector('#L4')!.classList.contains('src-target'));
  page.querySelector<HTMLAnchorElement>('#L10 .src-number')!.click();
  assert.equal(location.hash, '#metrics?query=lang:typescript&group=files&directory=src/app&file=src/app/main.ts&line=10');
  assert.equal(page.querySelector('.fx-source-forge')?.getAttribute('href'), 'https://forge.test/src/app/main.ts#L10');
  assert.deepEqual([...page.querySelectorAll('.src-target')].map(row => row.id), ['L10']);
  // A click marks the line without scrolling the page under the pointer.
  assert.deepEqual(scrolled, ['L4']);
});

test('the functions beside the source lead into it, an anonymous one named by its first line', async () => {
  const page = openFile({});
  // Before the source loads the functions are a plain list.
  assert.deepEqual(texts(page, '.fx-file .fx-function-list strong:not(.fx-function-score)'),
    ['run · line 3', '(anonymous) · line 7', 'generated']);
  await settle();
  const jumps = page.querySelector('.fx-function-jumps')!;
  assert.deepEqual(texts(jumps, '.fx-function-name'), ['run', 'export const later = () => {', 'generated']);
  assert.ok(jumps.querySelector('code.fx-function-name .tok-k'));
  assert.deepEqual(texts(jumps, '.fx-function-line'), ['3', '7']);
  assert.deepEqual(texts(jumps, '.fx-function-score'), ['12', '5', '1']);
  // A function without a line is listed, not offered as a button that goes nowhere.
  const still = jumps.querySelectorAll('.fx-function-jump')[2]!;
  assert.equal(still.tagName, 'SPAN');
  still.dispatchEvent(new Event('click'));
  assert.equal(page.querySelector('.src-target'), null);
  jumps.querySelectorAll<HTMLButtonElement>('button.fx-function-jump')[1]!.click();
  assert.deepEqual(scrolled, ['L7']);
  assert.ok(page.querySelector('#L7')!.classList.contains('src-target'));
  assert.equal(location.hash, '#metrics?directory=src/app&file=src/app/main.ts&line=7');
});

test('a file whose source cannot be read says so quietly', async () => {
  const page = openFile({ source: async () => null }, details({ lineCoverage: { 'src/app/main.ts': { covered: [[2, 4]], uncovered: [] } } }));
  assert.ok(page.querySelector('[aria-label="Lines show"]'));
  await settle();
  assert.equal(page.querySelector('.fx-source-missing')?.textContent, 'Source not available');
  // Nothing to shade, so no switch between findings and coverage.
  assert.equal(page.querySelector('[aria-label="Lines show"]'), null);
});

test('coverage shades the gutter with how often each line ran, and the choice is kept for the session and the address', async () => {
  const coverage = { 'src/app/main.ts': { covered: [[2, 4], [10, 11]] as [number, number][], uncovered: [[8, 8]] as [number, number][],
    partial: [[7, 7]] as [number, number][], hits: [[2, 4, 3], [7, 7, 1], [8, 8, 0], [10, 11, 1200]] as [number, number, number][] } };
  const page = openFile({}, details({ lineCoverage: coverage }));
  await settle();
  const toggle = page.querySelector('[aria-label="Lines show"]')!;
  assert.deepEqual(texts(toggle, 'button'), ['Issues', 'Coverage']);
  assert.equal(page.querySelector<HTMLElement>('.src')!.dataset.layer, 'issues');
  const cell = page.querySelector<HTMLElement>('#L2 .src-cov')!;
  assert.equal(cell.textContent, '3×');
  assert.equal(cell.getAttribute('role'), 'img');
  assert.equal(cell.getAttribute('aria-label'), 'Covered. Ran 3 times');
  assert.ok(cell.classList.contains('src-cov-mark-covered'));
  assert.equal(page.querySelector('#L10 .src-cov')?.textContent, '1.2K×');
  // A miss says it by colour alone; a line between records keeps the strip's tint and says nothing.
  assert.equal(page.querySelector('#L8 .src-cov')?.textContent, '');
  assert.equal(page.querySelector('#L8 .src-cov')?.getAttribute('aria-label'), 'Not covered');
  const bridged = page.querySelector('#L5 .src-cov')!;
  assert.equal(bridged.getAttribute('aria-hidden'), 'true');
  assert.ok(bridged.classList.contains('src-cov-mark-covered'));
  assert.equal(page.querySelector('#L1 .src-cov')?.getAttribute('aria-hidden'), 'true');
  toggle.querySelectorAll('button')[1]!.click();
  assert.equal(page.querySelector<HTMLElement>('.src')!.dataset.layer, 'coverage');
  assert.equal(sessionStorage.getItem('repometry.source-layer'), 'coverage');
  assert.equal(location.hash, '#metrics?directory=src/app&file=src/app/main.ts&layer=coverage');
  // The next file opens on coverage, unless its link asks for the findings.
  const again = openFile({}, details({ lineCoverage: coverage }));
  await settle();
  assert.equal(again.querySelector<HTMLElement>('.src')!.dataset.layer, 'coverage');
  const linked = openFile({ layer: 'issues' }, details({ lineCoverage: coverage }));
  await settle();
  assert.equal(linked.querySelector<HTMLElement>('.src')!.dataset.layer, 'issues');
});

test('a file’s path is copied from its name, or shown in full and selected where the clipboard is refused', async () => {
  const page = openFile({});
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('denied'); } } });
  try {
    page.querySelector<HTMLButtonElement>('.fx-source-name .fx-copy')!.click();
    await settle();
    assert.equal(page.querySelector('.fx-source-path')?.textContent, 'src/app/main.ts');
    assert.equal(page.querySelector('.fx-source-name [role="status"]')?.textContent, 'Path selected. Press your copy shortcut.');
  } finally {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
  }
});

test('a file’s details list its figures, the links to its findings and diagnostics, and a way to close them', () => {
  const inspection = details();
  useDetails(inspection);
  const aside = fileDetails(inspection, main, navigation());
  assert.equal(aside.getAttribute('aria-label'), 'File details');
  assert.equal(aside.querySelector('h2')?.textContent, 'main.ts');
  const close = aside.querySelector('.fx-close')!;
  assert.equal(close.getAttribute('href'), '#metrics?directory=src/app');
  assert.equal(close.getAttribute('aria-label'), 'Close file details');
  assert.deepEqual(factsOf(aside), {
    'Code lines': '10', 'Physical lines': '12', Size: '2 KB', 'Comment lines': '2', Functions: '3', Classes: '1', 'Peak cyclomatic': '12',
    'Cognitive complexity': '7', 'Line coverage': '75% | 3 of 4 lines', 'Branch coverage': '75%', Duplication: '20% | 2 of 10 code lines',
    'Remediation time': '45 min', 'Git changes': '5 | 30-day window',
  });
  assert.deepEqual(texts(aside, '.fx-aside-links a'), ['2 findings', '2 diagnostics']);
  assert.deepEqual([...aside.querySelectorAll('.fx-aside-links a')].map(link => link.getAttribute('href')),
    ['#issues?file=src/app/main.ts', '#diagnostics?file=src/app/main.ts']);
});

test('a file measured for little shows only what was measured, without links or functions', () => {
  const inspection = details({ findings: undefined, functions: [] }, { churnWindow: undefined });
  useDetails(inspection);
  const aside = fileDetails(inspection, { ...bare, quality: { churn: 2 } }, navigation());
  assert.deepEqual(factsOf(aside), { 'Physical lines': '3', Functions: '0', 'Peak cyclomatic': '—', 'Line coverage': '—', 'Git changes': '2' });
  assert.equal(aside.querySelector('.fx-aside-links'), null);
  assert.equal(aside.querySelector('h3'), null);
});

test('more than ten functions fold the rest away, most complex first', () => {
  const functions = Array.from({ length: 13 }, (_, index) => ({ name: `f${index}`, path: main.path, line: index + 1, complexity: index + 1 }));
  const aside = fileDetails(details({ functions }), main, navigation());
  assert.equal(aside.querySelector('h3')?.textContent, 'Functions by complexity');
  assert.equal(aside.querySelectorAll('section > .fx-function-list > li').length, 10);
  assert.equal(aside.querySelector('section > .fx-function-list strong')?.textContent, 'f12 · line 13');
  const rest = aside.querySelector('details.fx-functions')!;
  assert.equal(rest.querySelector('summary')?.textContent, '3 more');
  assert.deepEqual(texts(rest, 'li > .fx-function-score'), ['3', '2', '1']);
});

test('a folder’s totals say what it holds and what was measured in only some of its files', () => {
  const inspection = details();
  useDetails(inspection);
  const folder: Directory = { path: 'src/app', files: 3, lines: 19, bytes: 4096, functions: 3, complexity: { sum: 9, maximum: 12, measuredFunctions: 3 },
    lineCoverage: { covered: 3, total: 4 }, diagnosticCount: 2, sizeMeasuredFiles: 3, coverageMeasuredFiles: 1, values: { 1: 3, 2: 4, 3: 2 },
    quality: { codeLines: 10, cognitiveComplexity: 7, duplication: { duplicatedLines: 2, codeLines: 10 }, maintainability: { smells: 1, effortMinutes: 45 } } };
  const lockfile: Metrics = { path: 'src/app/package-lock.json', lines: 100, functions: null, complexity: null, lineCoverage: null, diagnosticCount: 0, analysed: false };
  const summary = directorySummary(folder, [main, { ...bare, quality: {} }, lockfile]);
  assert.equal(summary.getAttribute('aria-label'), 'Folder totals');
  assert.equal(summary.querySelector('h2')?.textContent, 'app');
  assert.equal(summary.querySelector('.fx-aside-selection'), null);
  assert.deepEqual(factsOf(summary), {
    'Tracked files': '3', 'Analyzed files': '2', Lockfiles: '1', 'Code lines': '10 | Measured in 1 of 2 files', 'Physical lines': '19', Size: '4 KB',
    Functions: '3', 'Peak cyclomatic': '12 | Measured in 1 of 2 files', 'Cognitive complexity': '7 | Measured in 1 of 2 files',
    Duplication: '20% | Measured in 1 of 2 files', 'Remediation time': '45 min | Measured in 1 of 2 files', 'Line coverage': '75%',
    'Branch coverage': '75%', TODOs: '2',
  });
});

test('a selection’s totals name it, and the root folder reads as all files', () => {
  const root: Directory = { path: '', files: 1, lines: 3, functions: null, complexity: null, lineCoverage: null, diagnosticCount: 0,
    sizeMeasuredFiles: 1, coverageMeasuredFiles: 0 };
  const selection = directorySummary(root, [bare], '1 of 3 files selected');
  assert.equal(selection.getAttribute('aria-label'), 'Selection totals');
  assert.equal(selection.querySelector('h2')?.textContent, 'Selection');
  assert.equal(selection.querySelector('.fx-aside-selection')?.textContent, '1 of 3 files selected');
  assert.equal(directorySummary(root, [bare]).querySelector('h2')?.textContent, 'All files');
  // No file here has measured branches, so Branch coverage has nothing to show and is left out; a count reads zero.
  assert.deepEqual(factsOf(selection), { 'Tracked files': '1', 'Physical lines': '3', 'Peak cyclomatic': '—', TODOs: '0' });
});

test('the inspection pages open by view, and a file without a source loader opens on the Metrics table', () => {
  const container = document.createElement('section');
  document.body.append(container);
  const inspection = details();
  renderFileView(container, 'metrics', inspection, navigation({ file: main.path }));
  assert.ok(container.querySelector('table.fx-table'));
  assert.equal(container.querySelector('.fx-file h2')?.textContent, 'main.ts');
  assert.equal(container.querySelector('[data-selected] .fx-entry')?.getAttribute('aria-current'), 'true');
  renderFileView(container, 'issues', inspection, navigation());
  assert.deepEqual(texts(container, '.fx-issue-summary strong'), ['dup', 'elsewhere', 'no-magic']);
  renderFileView(container, 'diagnostics', inspection, navigation());
  assert.equal(container.textContent, 'No analysis diagnostics for this commit.');
  // A folder the inspection does not hold opens the root.
  renderFileView(container, 'metrics', inspection, navigation({ directory: 'nowhere' }));
  assert.equal(container.querySelector<HTMLElement>('.fx-breadcrumbs')!.hidden, true);
  assert.equal(container.querySelector('.fx-aside h2')?.textContent, 'All files');
});
