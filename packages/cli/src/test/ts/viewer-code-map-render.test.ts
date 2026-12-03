import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InspectionDetails } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import type { DirectoryMetrics, Metrics } from '@repometry/report/internal/json/wire/file-metrics-model.js';
import type { MetricDescriptor } from '@repometry/report/internal/json/wire/summary-model.js';
import { renderSunburst } from '@repometry/report/internal/html/app/viewer-code-map.js';
import type { SunburstOptions } from '@repometry/report/internal/html/app/viewer-code-map.js';
import { useDetails } from '@repometry/report/internal/html/app/viewer-inspection.js';
import { mapShape, mapStub } from '@repometry/report/internal/html/app/viewer-map-shape.js';
import { useCatalog } from '@repometry/report/internal/html/app/viewer-metrics.js';
import type { PluginMetric } from '@repometry/report/internal/html/app/viewer-metrics.js';
import { collapseChain, fit, squarify } from '@repometry/report/internal/html/app/viewer-treemap.js';

type Quality = NonNullable<Metrics['quality']>;

function file(path: string, lines: number, codeLines: number, extra: Partial<Metrics> = {}, quality: Quality = {}): Metrics {
  return { path, lines, functions: 1, complexity: null, lineCoverage: null, diagnosticCount: 0, quality: { codeLines, ...quality }, ...extra };
}

function folder(path: string, files: number, lines: number, codeLines: number | undefined, extra: Partial<DirectoryMetrics> = {}): DirectoryMetrics {
  return { path, files, lines, functions: files, complexity: null, lineCoverage: null, diagnosticCount: 0, sizeMeasuredFiles: files,
    coverageMeasuredFiles: 0, ...codeLines === undefined ? {} : { quality: { codeLines } }, ...extra };
}

const peak = (maximum: number) => ({ complexity: { sum: maximum, maximum, measuredFunctions: 1 } });

const files: Metrics[] = [
  file('src/core/deep/a.ts', 120, 100, { ...peak(30), lineCoverage: { covered: 50, total: 100 } },
    { duplication: { duplicatedLines: 20, codeLines: 100 } }),
  file('src/core/b.ts', 60, 50, { ...peak(4), lineCoverage: { covered: 45, total: 50 } }, { duplication: { duplicatedLines: 0, codeLines: 50 } }),
  file('src/c.ts', 30, 25, { ...peak(12), lineCoverage: { covered: 25, total: 25 } }, { duplication: { duplicatedLines: 1, codeLines: 25 } }),
  file('docs/x.md', 40, 10, { analysed: false, functions: null }),
  file('README.md', 10, 5, { functions: null }),
  { path: 'assets/logo.svg', lines: 40, functions: null, complexity: null, lineCoverage: null, diagnosticCount: 0, analysed: false },
];

const directories: DirectoryMetrics[] = [
  folder('', 5, 260, 190, peak(30)),
  folder('src', 3, 210, 175, { ...peak(30), lineCoverage: { covered: 120, total: 175 } }),
  folder('src/core', 2, 180, 150, { ...peak(30), lineCoverage: { covered: 95, total: 150 } }),
  folder('src/core/deep', 1, 120, 100, { ...peak(30), lineCoverage: { covered: 50, total: 100 } }),
  folder('docs', 1, 40, 10),
  // Only counted, so it has no code lines: its map is sized by physical lines, and the root map leaves it out.
  folder('assets', 1, 40, undefined),
];

function inspection(overrides: Partial<InspectionDetails> = {}, metrics: Partial<InspectionDetails['metrics']> = {}): InspectionDetails {
  return {
    metrics: {
      schema: 'urn:repometry:schema:file-metrics:1', subject: { kind: 'commit', id: 'a'.repeat(40) }, generatedAt: '2026-01-01T00:00:00.000Z',
      status: 'complete', scope: { files: 5, parsed: 5 }, unassignedDiagnostics: 0, files, directories,
      hotspots: { complexity: [], missedLines: [] }, ...metrics,
    },
    functions: [], diagnostics: [], ...overrides,
  };
}

const href: SunburstOptions['href'] = (view, options) =>
  `#${view}?dir=${options?.directory ?? ''}${options?.file ? `&file=${options.file}` : ''}`;

function draw(details: InspectionDetails, options: Partial<SunburstOptions> = {}): HTMLElement {
  resetDom();
  const panel = renderSunburst(details, { metric: 'complexity', href, ...options });
  document.body.append(panel);
  return panel;
}

const wedges = (panel: HTMLElement) => [...panel.querySelectorAll<SVGAElement>('.fx-wedge')];
const wedge = (panel: HTMLElement, path: string) => panel.querySelector<SVGAElement>(`.fx-wedge[data-path="${path}"]`)!;
const band = (panel: HTMLElement, path: string) => wedge(panel, path).querySelector('path')!.getAttribute('data-band');
const legend = (panel: HTMLElement) => [...panel.querySelectorAll('.fx-scale-words span')].map(word => word.textContent);

test('the sunburst draws every file and folder as a linked wedge, sized by code lines and coloured by complexity', () => {
  const panel = draw(inspection());
  assert.equal(panel.getAttribute('aria-label'), 'Code map');
  assert.equal(panel.dataset.shape, 'rings');
  assert.equal(panel.dataset.palette, 'heat');
  assert.deepEqual(legend(panel), ['1–5', '6–10', '11–20', '21–50', '51+']);
  const canvas = panel.querySelector('svg')!;
  assert.equal(canvas.getAttribute('viewBox'), '0 0 400 400');
  assert.equal(canvas.getAttribute('aria-label'),
    'Code map of the repository root. Wedge size shows code lines. Colour shows the most complex function.');
  assert.deepEqual(wedges(panel).map(item => item.dataset.path).sort(),
    ['README.md', 'docs', 'docs/x.md', 'src', 'src/c.ts', 'src/core', 'src/core/b.ts', 'src/core/deep', 'src/core/deep/a.ts']);
  assert.equal(wedge(panel, 'src/core').getAttribute('href'), '#hotspots?dir=src/core');
  assert.equal(wedge(panel, 'src/c.ts').getAttribute('href'), '#metrics?dir=src&file=src/c.ts');
  assert.equal(wedge(panel, 'src/c.ts').getAttribute('aria-label'), 'src/c.ts · 25 code lines · 12 peak cyclomatic');
  assert.equal(wedge(panel, 'README.md').getAttribute('aria-label'), 'README.md · 5 code lines · Not measured');
  assert.deepEqual(['src/core/deep/a.ts', 'src/core/b.ts', 'src/c.ts', 'README.md', 'docs/x.md'].map(path => band(panel, path)),
    ['3', '0', '2', 'none', 'none'], 'unmeasured and unread files are grey');
  assert.equal(band(panel, 'docs'), 'none', 'a folder of unread files is grey');
  assert.deepEqual([...panel.querySelectorAll('.fx-sunburst-value, .fx-sunburst-unit')].map(label => label.textContent), ['190', 'code lines']);
});

test('pointing at a wedge reads it out and keeps its parents and contents in colour until the pointer leaves', () => {
  const panel = draw(inspection(), { metric: 'missedLines' });
  const canvas = panel.querySelector('svg')!;
  const summary = panel.querySelector('.fx-map-summary')!;
  wedge(panel, 'src/core').dispatchEvent(new Event('pointerenter'));
  assert.equal(canvas.hasAttribute('data-inspecting'), true);
  assert.deepEqual(wedges(panel).filter(item => item.hasAttribute('data-related')).map(item => item.dataset.path).sort(),
    ['src', 'src/core', 'src/core/b.ts', 'src/core/deep', 'src/core/deep/a.ts']);
  assert.equal(summary.querySelector('code')?.textContent, 'src/core');
  assert.equal(summary.querySelector('strong')?.textContent, '55 uncovered lines · 63.3% covered');
  assert.equal(summary.classList.contains('fx-map-hint'), false);
  assert.ok(canvas.querySelector('.fx-wedge-outline'), 'the pointed wedge is outlined');
  canvas.dispatchEvent(new Event('pointerleave'));
  assert.equal(canvas.hasAttribute('data-inspecting'), false);
  assert.equal(wedges(panel).some(item => item.hasAttribute('data-related')), false);
  assert.equal(summary.textContent, '');
  assert.equal(canvas.querySelector('.fx-wedge-outline'), null);
});

test('focus moving between wedges keeps the readout, and leaving the map clears it', () => {
  const panel = draw(inspection(), { metric: 'duplication' });
  const canvas = panel.querySelector('svg')!;
  const summary = panel.querySelector('.fx-map-summary')!;
  wedge(panel, 'src/core/deep/a.ts').dispatchEvent(new Event('focus'));
  assert.equal(summary.querySelector('strong')?.textContent, '20 duplicated lines · 20% duplicated');
  canvas.dispatchEvent(new FocusEvent('focusout', { relatedTarget: wedge(panel, 'src/c.ts') }));
  assert.equal(canvas.hasAttribute('data-inspecting'), true);
  canvas.dispatchEvent(new FocusEvent('focusout', { relatedTarget: document.body }));
  assert.equal(canvas.hasAttribute('data-inspecting'), false);
  assert.equal(summary.textContent, '');
});

test('the duplication and coverage maps band each place by its share, with legends written from the limits', () => {
  const duplication = draw(inspection(), { metric: 'duplication' });
  assert.deepEqual(legend(duplication), ['0%', '<3%', '3–10%', '10–25%', '25%+']);
  assert.deepEqual(['src/core/deep/a.ts', 'src/core/b.ts', 'src/c.ts'].map(path => band(duplication, path)), ['3', '0', '2']);
  const coverage = draw(inspection(), { metric: 'missedLines' });
  // Coverage steps as its grades do: 90% covered is still an A, 50% an F.
  assert.deepEqual(legend(coverage), ['<10%', '10–20%', '20–30%', '30–40%', '40%+']);
  assert.deepEqual(['src/core/deep/a.ts', 'src/core/b.ts', 'src/c.ts'].map(path => band(coverage, path)), ['4', '0', '0']);
  assert.equal(coverage.querySelector('svg')?.getAttribute('aria-label')?.endsWith('Colour shows the share of uncovered lines.'), true);
});

test('the profile\'s band limits set the scale, unless they are malformed', () => {
  const custom = draw(inspection({ bands: { complexity: [3, 6, 9, 12], duplication: [0.01, 0.02, 0.03] } }));
  assert.deepEqual(legend(custom), ['1–3', '4–6', '7–9', '10–12', '13+']);
  assert.equal(band(custom, 'src/c.ts'), '3');
  const sharper = draw(inspection({ bands: { duplication: [0.01, 0.02, 0.5] } }), { metric: 'duplication' });
  assert.deepEqual(legend(sharper), ['0%', '<1%', '1–2%', '2–50%', '50%+']);
  const malformed = draw(inspection({ bands: { complexity: [10, 5, 20, 50] } }));
  assert.deepEqual(legend(malformed), ['1–5', '6–10', '11–20', '21–50', '51+']);
  const short = draw(inspection({ bands: { complexity: [10, 20] } }));
  assert.deepEqual(legend(short), ['1–5', '6–10', '11–20', '21–50', '51+']);
});

test('a relative metric shades by the busiest place at each depth and reads Lower to Higher', () => {
  const churned = files.map(entry => ({ ...entry, quality: { ...entry.quality, churn: entry.path === 'src/c.ts' ? 10 : 2 } }));
  const panel = draw(inspection({}, { files: churned }), { metric: 'churn' });
  assert.equal(panel.dataset.palette, 'neutral');
  assert.deepEqual([...panel.querySelectorAll('.fx-scale > span:not(.fx-scale-bar)')].map(word => word.textContent), ['Lower', 'Higher']);
  assert.equal(band(panel, 'src/c.ts'), '4');
  assert.equal(band(panel, 'src/core/b.ts'), '1');
  assert.equal(wedge(panel, 'src/c.ts').getAttribute('aria-label'), 'src/c.ts · 25 code lines · 10 git changes');
});

test('a map with nothing measured, or standing in for an unmeasured area, is grey with a note', () => {
  const unmeasured = draw(inspection(), { metric: 'cognitive' });
  assert.equal(unmeasured.dataset.palette, 'none');
  assert.equal(unmeasured.querySelector('.fx-note')?.textContent, 'Nothing measured for this map, so it shows sizes only.');
  const muted = draw(inspection(), { muted: true });
  assert.equal(muted.dataset.palette, 'none');
  assert.equal(muted.querySelector('.fx-scale'), null);
});

test('the security map colours each place by its worst finding, and a folder by the worst inside it', () => {
  const panel = draw(inspection(), { levels: new Map([['src/core/b.ts', 3], ['README.md', 1]]) });
  assert.equal(panel.dataset.palette, 'grade');
  assert.deepEqual(legend(panel), ['None', 'Low', 'Medium', 'High', 'Critical']);
  assert.deepEqual(['src/core/b.ts', 'src/core', 'src', 'src/c.ts', 'docs/x.md', 'README.md'].map(path => band(panel, path)),
    ['3', '3', '3', '0', '0', '1']);
  assert.equal(wedge(panel, 'src/core/b.ts').getAttribute('aria-label'), 'src/core/b.ts · 50 code lines · High risk');
  assert.match(panel.querySelector('svg')?.getAttribute('aria-label') ?? '', /Colour shows the worst security finding\.$/);
});

test('a folder\'s map shows only what is inside it, and a folder without code lines is sized by physical lines', () => {
  const inner = draw(inspection(), { directory: 'src/core' });
  assert.deepEqual(wedges(inner).map(item => item.dataset.path).sort(), ['src/core/b.ts', 'src/core/deep', 'src/core/deep/a.ts']);
  assert.match(inner.querySelector('svg')?.getAttribute('aria-label') ?? '', /^Code map of src\/core\. /);
  const assets = draw(inspection(), { directory: 'assets' });
  assert.equal(assets.querySelector('svg')?.getAttribute('aria-label')?.includes('Wedge size shows physical lines.'), true);
  assert.equal(wedge(assets, 'assets/logo.svg').getAttribute('aria-label'), 'assets/logo.svg · 40 physical lines · Not measured');
  assert.ok(wedge(assets, 'assets/logo.svg').querySelector('path')?.getAttribute('d')?.includes('A196,196 0 1 1'),
    'a single file fills the whole ring');
});

test('a folder with no measured lines says there is nothing to show', () => {
  const panel = draw(inspection(), { directory: 'vendor' });
  assert.equal(panel.querySelector('.fx-note')?.textContent, 'No measured lines to show for this folder.');
  assert.equal(panel.querySelector('svg'), null);
});

test('the compact map has no title or legend, and a shorter treemap canvas', () => {
  const rings = draw(inspection(), { compact: true });
  assert.equal(rings.className, 'fx-sunburst fx-sunburst-compact');
  assert.equal(rings.hasAttribute('aria-label'), false);
  assert.equal(rings.querySelector('.fx-scale'), null);
  assert.equal(rings.querySelector('.fx-sunburst-value'), null, 'the scope line already states the total');
  const tiles = draw(inspection(), { compact: true, shape: 'tiles' });
  assert.equal(tiles.querySelector('svg')?.getAttribute('viewBox'), '0 0 400 320');
});

test('the treemap frames folders under their names and labels the files that have room', () => {
  const panel = draw(inspection(), { shape: 'tiles' });
  const canvas = panel.querySelector('svg')!;
  assert.equal(panel.dataset.shape, 'tiles');
  assert.ok(canvas.classList.contains('fx-treemap'));
  assert.equal(canvas.getAttribute('viewBox'), '0 0 640 420');
  assert.match(canvas.getAttribute('aria-label') ?? '', /Tile size shows code lines\./);
  assert.equal(panel.querySelector('.fx-sunburst-value'), null, 'tiles have no centre for a total');
  assert.deepEqual([...canvas.querySelectorAll('.fx-tile-folder')].map(tile => (tile as SVGAElement).dataset.path).sort(),
    ['docs', 'src', 'src/core', 'src/core/deep']);
  const labels = [...canvas.querySelectorAll('.fx-tile-label')].map(label => label.textContent);
  assert.ok(labels.includes('src/'), 'a folder is named with a slash');
  assert.ok(labels.includes('c.ts'), 'a file is named by its base name');
  assert.ok(wedge(panel, 'src/core/deep/a.ts').querySelector('.fx-tile-label-light'), 'a dark tile has a light label');
  const area = (path: string) => {
    const [w, h] = [...wedge(panel, path).querySelector('path')!.getAttribute('d')!.matchAll(/[hv](-?[\d.]+)/g)].map(match => Number(match[1]));
    return w! * h!;
  };
  assert.ok(area('src') > area('docs') && area('docs') > area('README.md'), 'tiles are sized by code lines');
});

test('the shape switch remembers the choice and redraws the map', () => {
  resetDom();
  assert.equal(mapShape(), 'rings');
  const chosen: string[] = [];
  const panel = renderSunburst(inspection(), { metric: 'complexity', href, reshape: shape => chosen.push(shape) });
  const group = panel.querySelector('[role="group"][aria-label="Map shape"]')!;
  assert.deepEqual([...group.querySelectorAll('button')].map(button => [button.textContent, button.getAttribute('aria-pressed')]),
    [['Sunburst', 'true'], ['Treemap', 'false']]);
  group.querySelectorAll('button')[1]!.click();
  assert.deepEqual(chosen, ['tiles']);
  assert.equal(mapShape(), 'tiles');
  assert.equal(renderSunburst(inspection(), { metric: 'complexity', href }).dataset.shape, 'tiles');
});

test('the map\'s title row holds the controls the page passes', () => {
  const controls = document.createElement('label');
  controls.textContent = 'Colour by';
  const panel = draw(inspection(), { controls });
  assert.equal(panel.querySelector('.fx-map-heading')?.textContent, 'Colour by');
});

test('the loading stand-in keeps the map\'s frame and switches shape in place', () => {
  resetDom();
  const stub = mapStub();
  document.body.append(stub);
  assert.equal(stub.getAttribute('aria-busy'), 'true');
  assert.equal(stub.dataset.shape, 'rings');
  assert.ok(stub.querySelector('svg circle'));
  stub.querySelectorAll('button')[1]!.click();
  const replaced = document.querySelector<HTMLElement>('.fx-map-stub')!;
  assert.notEqual(replaced, stub);
  assert.equal(replaced.dataset.shape, 'tiles');
  assert.equal(replaced.querySelector('svg')?.getAttribute('viewBox'), '0 0 400 320');
  assert.ok(replaced.querySelector('svg rect'));
});

test('a plugin\'s metric colours the map by its own bands or relative to the highest place', () => {
  const catalog: MetricDescriptor[] = [
    { id: 'fixture.todo-count/v1', label: 'TODO comments', unit: 'count', scope: 'file', aggregate: 'sum', better: 'lower' },
    { id: 'fixture.doc-ratio/v1', label: 'Documented share', unit: 'ratio', scope: 'file', aggregate: 'sum', better: 'higher',
      bands: [0.2, 0.4, 0.6, 0.8] },
  ] as MetricDescriptor[];
  const valued = files.map((entry, index) => ({ ...entry, values: { 0: index, 1: index / 5 } }));
  const details = inspection({}, { files: valued, catalog });
  useCatalog(catalog);
  useDetails(details);
  const todo = draw(details, { metric: 'todo-count' as PluginMetric });
  assert.equal(todo.dataset.palette, 'heat');
  assert.match(todo.querySelector('svg')?.getAttribute('aria-label') ?? '',
    /Colour shows todo comments relative to the highest file, or folder at the same depth\.$/);
  assert.deepEqual([...todo.querySelectorAll('.fx-scale > span:not(.fx-scale-bar)')].map(word => word.textContent), ['Lower', 'Higher']);
  assert.equal(wedge(todo, 'src/c.ts').getAttribute('aria-label'), 'src/c.ts · 25 code lines · 2 todo comments');
  const documented = draw(details, { metric: 'doc-ratio' as PluginMetric });
  assert.deepEqual(legend(documented), ['80%+', '60–80%', '40–60%', '20–40%', '<20%']);
  assert.match(documented.querySelector('svg')?.getAttribute('aria-label') ?? '', /Colour shows documented share\.$/);
  useCatalog(undefined);
});

test('the treemap layout keeps tiles near square and inside the room', () => {
  const branch = (path: string, area: number, folder = false) =>
    ({ entry: file(path, area, area), folder, area, score: null });
  const placed = squarify([branch('a', 6), branch('b', 6), branch('c', 4), branch('d', 3), branch('e', 2), branch('f', 2), branch('g', 1)],
    { x: 0, y: 0, w: 6, h: 4 });
  assert.deepEqual(placed.map(({ branch }) => branch.entry.path), ['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  const total = placed.reduce((sum, { box }) => sum + box.w * box.h, 0);
  assert.ok(Math.abs(total - 24) < 1e-9, 'the tiles fill the room');
  for (const { box } of placed) assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.w <= 6 + 1e-9 && box.y + box.h <= 4 + 1e-9);
  assert.deepEqual(squarify([branch('a', 0)], { x: 0, y: 0, w: 10, h: 10 }), []);
  assert.deepEqual(squarify([branch('a', 1)], { x: 0, y: 0, w: 0, h: 10 }), []);
  assert.equal(fit('component.ts', 100), 'component.ts');
  assert.equal(fit('component.ts', 40), 'compo…');
  assert.equal(fit('component.ts', 12), '');
  const byParent = new Map([['src', [branch('src/main', 1, true)]], ['src/main', [branch('src/main/ts', 1, true)]],
    ['src/main/ts', [branch('src/main/ts/a.ts', 1), branch('src/main/ts/b.ts', 1)]]]);
  const chain = collapseChain(byParent, branch('src', 1, true));
  assert.equal(chain.name, 'src/main/ts');
  assert.deepEqual(chain.inner.map(item => item.entry.path), ['src/main/ts/a.ts', 'src/main/ts/b.ts']);
});
