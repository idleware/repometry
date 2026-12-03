import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Metrics } from '@repometry/report/internal/json/wire/file-metrics-model.js';
import { fileMetricsSchema } from '@repometry/report/internal/json/wire/file-metrics-model.js';
import { dependenciesSchema } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import type { DependencyAsset, InspectionDetails } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import { encodeDependencies, partResponses, servedInventory } from './helpers/dependency-files.js';
import { renderSunburst } from '@repometry/report/internal/html/app/viewer-code-map.js';
import { dependencyRing } from '@repometry/report/internal/html/app/viewer-dependency-ring.js';
import { languageRing } from '@repometry/report/internal/html/app/viewer-language-ring.js';
import { licenseRing } from '@repometry/report/internal/html/app/viewer-license-ring.js';
import type { Clause } from '@repometry/report/internal/html/app/viewer-filter.js';
import { renderLanguages } from '@repometry/report/internal/html/app/viewer-language-bar.js';
import { useLanguages } from '@repometry/report/internal/html/app/viewer-languages.js';
import type { Branch, MapDraw } from '@repometry/report/internal/html/app/viewer-map-shape.js';
import { centerLabel, drawRings } from '@repometry/report/internal/html/app/viewer-sunburst.js';

const tick = () => new Promise(resolve => setTimeout(resolve, 20));

const file = (path: string, extra: Partial<Metrics> = {}): Metrics =>
  ({ path, lines: 100, functions: 1, complexity: null, lineCoverage: null, diagnosticCount: 0, ...extra });

beforeEach(() => resetDom());

// The dependency ring.

const item = (name: string, groups: string[]) => ({ name, licenseKind: 'osi' as const, license: 'MIT', groups, line: 1, endLine: 2 });

const asset = encodeDependencies({ schema: dependenciesSchema, inputs: [{
  path: 'package-lock.json', ecosystem: 'npm', facts: ['license'], groups: [], licenseKinds: { osi: 7, other: 0, unknown: 0 },
  packages: [item('react', ['prod']), item('lodash', ['prod']), item('zod', ['prod']), item('vitest', ['dev']), item('tsx', ['dev']),
    item('fsevents', ['dev', 'optional']), item('loose', [])],
}] } as unknown as DependencyAsset);

const inputs = [{ path: 'package-lock.json', checked: 7, unlabelled: 1, ecosystem: 'npm', groups: [], licenseKinds: { osi: 7, other: 0, unknown: 0 } }];

function stubFetch(t: TestContext): string[] {
  const requested: string[] = [];
  // The ring asks for the inventory's index; its parts follow from the index.
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    if (!partResponses(asset).has(path)) requested.push(path);
    return servedInventory(asset)(path);
  });
  return requested;
}

const legend = (panel: Element) => [...panel.querySelectorAll('.deps-ring-legend > div > span')].map(entry => entry.textContent);
const titles = (panel: Element) => [...panel.querySelectorAll('svg title')].map(title => title.textContent);

test('the dependency ring loads the inventory and splits the packages by label set, largest first and no label last', async t => {
  const requested = stubFetch(t);
  const panel = dependencyRing(inputs, 'dependencies/ring-one.json');
  document.body.append(panel);
  // Until the file arrives, the frame alone.
  assert.equal(panel.querySelectorAll('.fx-wedge').length, 1);
  assert.equal(panel.querySelector('path')!.getAttribute('data-band'), 'none');
  assert.equal(panel.getAttribute('aria-label'), 'Dependencies by label.');
  await tick();
  assert.deepEqual(requested, ['./dependencies/ring-one.json']);
  assert.deepEqual(titles(panel), ['prod · 3 packages', 'dev · 2 packages', 'dev + optional · 1 package', 'no label · 1 package']);
  assert.deepEqual([...panel.querySelectorAll('svg path')].map(path => path.getAttribute('data-band')), ['0', '1', '2', 'none']);
  assert.equal(panel.querySelector('.deps-ring-total')!.textContent, '7');
  assert.deepEqual(legend(panel), ['prod3', 'dev2', 'dev + optional1', 'no label1']);
  // Labels read as the lockfile wrote them; "no label" is no label.
  assert.deepEqual([...panel.querySelectorAll('.deps-ring-legend code')].map(code => code.textContent), ['prod', 'dev', 'dev + optional']);
  assert.equal(panel.getAttribute('aria-label'), '7 packages by label: prod 3, dev 2, dev + optional 1, no label 1.');
  assert.equal(panel.dataset.palette, 'category');
});

test('an inventory already loaded draws the ring at once, without fetching it again', async t => {
  const requested = stubFetch(t);
  document.body.append(dependencyRing(inputs, 'dependencies/ring-two.json'));
  await tick();
  const again = dependencyRing(inputs, 'dependencies/ring-two.json');
  assert.equal(again.querySelector('.deps-ring-total')!.textContent, '7');
  assert.equal(requested.length, 1);
});

test('a ring replaced before its inventory arrives is left alone', async t => {
  stubFetch(t);
  const panel = dependencyRing(inputs, 'dependencies/ring-three.json');
  await tick();
  assert.equal(panel.querySelectorAll('.fx-wedge').length, 1);
  assert.equal(panel.querySelector('.deps-ring-total'), null);
});

test('without an inventory the dependency ring is the grey frame, and nothing is fetched', async t => {
  const requested = stubFetch(t);
  const none = dependencyRing(undefined, undefined);
  assert.equal(none.getAttribute('aria-label'), 'No dependency inventory for this commit.');
  assert.equal(none.querySelectorAll('.fx-wedge').length, 1);
  assert.equal(legend(none).length, 0);
  dependencyRing([], 'dependencies/ring-four.json');
  dependencyRing(inputs, undefined);
  await tick();
  assert.deepEqual(requested, []);
});

test('an inventory that cannot be read leaves the frame', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('Not found', { status: 404 }));
  const panel = dependencyRing(inputs, 'dependencies/ring-missing.json');
  document.body.append(panel);
  await tick();
  assert.equal(panel.querySelectorAll('.fx-wedge').length, 1);
  assert.equal(panel.querySelector('.deps-ring-total'), null);
});

// The code map's rings.

function branch(path: string, area: number, folder = false): Branch {
  return { entry: file(path), folder, area, score: null };
}

function fakeMap(byParent: Map<string, Branch[]>, depth: number, cap = Infinity): MapDraw & { readonly paths: string[] } {
  const paths: string[] = [];
  return {
    byParent, depth, paths,
    get drawn() { return Math.min(paths.length, cap); },
    shade: () => 'none',
    tile(drawn, outline) {
      paths.push(drawn.entry.path);
      assert.ok(outline.startsWith('M'));
      return document.createElementNS('http://www.w3.org/2000/svg', 'a') as unknown as SVGAElement;
    },
  };
}

test('the rings draw each folder one ring further out, as deep as the map shows', () => {
  const byParent = new Map([
    ['', [branch('src', 80, true), branch('README.md', 20)]],
    ['src', [branch('src/lib', 60, true), branch('src/main.ts', 20)]],
    ['src/lib', [branch('src/lib/deep.ts', 60)]],
  ]);
  const deep = fakeMap(byParent, 3);
  drawRings(deep, byParent.get('')!, 0, 2 * Math.PI, 0);
  assert.deepEqual(deep.paths, ['src', 'src/lib', 'src/lib/deep.ts', 'src/main.ts', 'README.md']);
  const shallow = fakeMap(byParent, 2);
  drawRings(shallow, byParent.get('')!, 0, 2 * Math.PI, 0);
  assert.deepEqual(shallow.paths, ['src', 'src/lib', 'src/main.ts', 'README.md']);
});

test('wedges too thin to see or point at are left out, and the ones after them keep their place', () => {
  const byParent = new Map([['', [branch('big.ts', 10_000), branch('tiny.ts', 1), branch('also-big.ts', 10_000)]]]);
  const map = fakeMap(byParent, 1);
  drawRings(map, byParent.get('')!, 0, 2 * Math.PI, 0);
  assert.deepEqual(map.paths, ['big.ts', 'also-big.ts']);
});

test('the map stops drawing wedges past its limit', () => {
  const many = Array.from({ length: 10 }, (_, index) => branch(`f${index}.ts`, 1));
  const byParent = new Map([['', many]]);
  const map = fakeMap(byParent, 1, 144);
  // A map that already holds its most wedges draws no more.
  for (let index = 0; index < 144; index++) map.paths.push(`earlier-${index}`);
  drawRings(map, many, 0, 2 * Math.PI, 0);
  assert.equal(map.paths.length, 144);
});

test('the ring hole states the total the map is sized by, and its units', () => {
  const center = centerLabel(12_345, 'code lines');
  assert.equal(center.getAttribute('aria-hidden'), 'true');
  assert.equal(center.querySelector('.fx-sunburst-value')!.textContent, '12,345');
  assert.equal(center.querySelector('.fx-sunburst-unit')!.textContent, 'code lines');
});

test('the full code map shows its total in the centre of the rings', () => {
  const details = { metrics: { schema: fileMetricsSchema, files: [file('a.ts', { lines: 300 }), file('b.ts', { lines: 200 })], directories: [],
    hotspots: { complexity: [], missedLines: [] } }, functions: [], diagnostics: [] } as unknown as InspectionDetails;
  const map = renderSunburst(details, { metric: 'complexity', shape: 'rings', href: () => '#metrics' });
  assert.equal(map.querySelector('.fx-sunburst-value')!.textContent, '500');
  assert.equal(map.querySelector('.fx-sunburst-unit')!.textContent, 'physical lines');
});

// The language bar.

const languages = { files: [], languages: [{ id: 'typescript', label: 'TypeScript', color: '#3178c6', analysed: true },
  { id: 'css', label: 'CSS', color: '#563d7c', analysed: true }] } as const;

const sized = [
  file('src/a.ts', { bytes: 5000, language: 0 }),
  file('src/b.css', { bytes: 3000, language: 1 }),
  file('package-lock.json', { bytes: 1999, analysed: false }),
  file('logo.bin', { bytes: 1, analysed: false }),
];

function chips(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLButtonElement>('button.fx-language')].map(button => ({
    name: button.querySelector('.fx-language-name')!.textContent,
    share: button.querySelector('.fx-language-share')!.textContent,
    pressed: button.getAttribute('aria-pressed'),
  }));
}

test('the language bar weighs the languages by size, lockfiles and ignored files last, each share in the legend', () => {
  useLanguages(languages as never);
  const container = document.createElement('div');
  renderLanguages(container, sized, [], () => {});
  assert.equal(container.hidden, false);
  assert.deepEqual(chips(container), [
    { name: 'TypeScript', share: '50%', pressed: 'false' },
    { name: 'CSS', share: '30%', pressed: 'false' },
    { name: 'Lockfiles', share: '20%', pressed: 'false' },
    { name: 'Ignored', share: '<0.1%', pressed: 'false' },
  ]);
  const legend = container.querySelector('.fx-language-legend')!;
  assert.equal(legend.getAttribute('role'), 'group');
  assert.equal(legend.getAttribute('aria-label'), 'Languages by size');
  // The legend's label names what the bar weighs; nothing on screen repeats it.
  assert.equal(container.querySelector('.fx-language-measure'), null);
  assert.ok(container.querySelector('button.fx-language-lockfile'));
  assert.ok(container.querySelector('button.fx-language-unread'));
  const segments = [...container.querySelectorAll<HTMLElement>('.fx-language-segment')];
  assert.deepEqual(segments.map(segment => segment.style.flexGrow), ['5000', '3000', '1999', '1']);
  assert.ok(segments.every(segment => !segment.classList.contains('fx-off')));
});

test('a click on a language adds its clause to the query, and a click on a pressed one takes it out', () => {
  useLanguages(languages as never);
  const container = document.createElement('div');
  const queries: Clause[][] = [];
  renderLanguages(container, sized, [{ kind: 'path', value: 'src' }], clauses => queries.push(clauses));
  container.querySelectorAll<HTMLButtonElement>('button.fx-language')[0]!.click();
  container.querySelectorAll<HTMLButtonElement>('button.fx-language')[2]!.click();
  assert.deepEqual(queries, [
    [{ kind: 'path', value: 'src' }, { kind: 'lang', value: 'TypeScript' }],
    [{ kind: 'path', value: 'src' }, { kind: 'lockfile', value: 'yes' }],
  ]);
  queries.length = 0;
  renderLanguages(container, sized, [{ kind: 'lang', value: 'typescript' }], clauses => queries.push(clauses));
  container.querySelector<HTMLButtonElement>('button.fx-language')!.click();
  assert.deepEqual(queries, [[]]);
});

test('a picked language is pressed and the rest of the bar dims, even for a language this selection lacks', () => {
  useLanguages(languages as never);
  const container = document.createElement('div');
  renderLanguages(container, sized, [{ kind: 'lang', value: 'css' }], () => {});
  assert.deepEqual(chips(container).map(chip => chip.pressed), ['false', 'true', 'false', 'false']);
  assert.deepEqual([...container.querySelectorAll('.fx-language-segment')].map(segment => segment.classList.contains('fx-off')),
    [true, false, true, true]);
  renderLanguages(container, sized, [{ kind: 'lang', value: 'Go' }], () => {});
  assert.ok([...container.querySelectorAll('.fx-language-segment')].every(segment => segment.classList.contains('fx-off')));
  renderLanguages(container, sized, [{ kind: 'analysed', value: 'no' }], () => {});
  assert.deepEqual(chips(container).map(chip => chip.pressed), ['false', 'false', 'false', 'true']);
  assert.deepEqual([...container.querySelectorAll('.fx-language-segment')].map(segment => segment.classList.contains('fx-off')),
    [true, true, true, false]);
});

test('the bar says what it weighs when the files carry no sizes', () => {
  useLanguages(languages as never);
  const container = document.createElement('div');
  renderLanguages(container, [file('a.ts', { language: 0, quality: { codeLines: 30 } }), file('b.css', { language: 1, quality: { codeLines: 10 } })],
    [], () => {});
  assert.equal(container.querySelector('.fx-language-legend')!.getAttribute('aria-label'), 'Languages by code lines');
  renderLanguages(container, [file('a.ts', { language: 0, lines: 30 }), file('b.css', { language: 1, lines: 10, analysed: false })], [], () => {});
  assert.equal(container.querySelector('.fx-language-legend')!.getAttribute('aria-label'), 'Languages by physical lines');
  assert.deepEqual(chips(container).map(chip => [chip.name, chip.share]), [['TypeScript', '75%'], ['Ignored', '25%']]);
});

test('the bar hides for a single language or no weight at all', () => {
  useLanguages(languages as never);
  const container = document.createElement('div');
  renderLanguages(container, [file('a.ts', { bytes: 10, language: 0 }), file('b.ts', { bytes: 20, language: 0 })], [], () => {});
  assert.equal(container.hidden, true);
  assert.equal(container.children.length, 0);
  renderLanguages(container, [file('a.ts', { bytes: 0, language: 0 }), file('b.css', { bytes: 0, language: 1 })], [], () => {});
  assert.equal(container.hidden, true);
  renderLanguages(container, [], [], () => {});
  assert.equal(container.hidden, true);
});

// The language and license rings.

test('the language ring splits the code lines by language, a sliver still reading as present', () => {
  const details = { metrics: { ...languages, files: [
    file('a.ts', { language: 0, quality: { codeLines: 9_995 } }), file('b.css', { language: 1, quality: { codeLines: 5 } }),
    file('yarn.lock', { quality: { codeLines: 50_000 } }), file('skipped.ts', { language: 0, analysed: false, quality: { codeLines: 400 } }),
  ] }, functions: [], diagnostics: [] } as unknown as InspectionDetails;
  const ring = languageRing(details);
  assert.deepEqual(titles(ring), ['TypeScript · 100%', 'CSS · <0.1%']);
  assert.deepEqual([...ring.querySelectorAll<SVGPathElement>('svg path')].map(path => path.style.fill), ['#3178c6', '#563d7c']);
  assert.deepEqual(legend(ring), ['TypeScript100%', 'CSS<0.1%']);
  assert.equal(ring.getAttribute('aria-label'), 'Code lines by language: TypeScript 100%, CSS <0.1%.');
});

test('the license ring draws a wedge per license kind it found, and the legend counts all three', () => {
  const ring = licenseRing({ grade: 'B', checked: 4, inputs: 1, low: 1, medium: 0, high: 0, unknown: 0, licenseKinds: { osi: 3, other: 0, unknown: 1 } });
  assert.deepEqual(titles(ring), ['OSI-approved · 3 · 75%', 'Unknown · 1 · 25%']);
  assert.deepEqual([...ring.querySelectorAll('svg path')].map(path => path.getAttribute('data-band')), ['0', 'none']);
  const rows = [...ring.querySelectorAll<HTMLElement>('.license-legend > div')];
  assert.deepEqual(rows.map(row => [row.dataset.kind, row.textContent, row.title]), [['osi', 'OSI-approved3', '75%'], ['other', 'Other0', '0%'],
    ['unknown', 'Unknown1', '25%']]);
  assert.equal(ring.dataset.palette, 'grade');
});

test('a license ring with nothing checked is the grey ring with a legend of zeros, and without kinds no legend', () => {
  const empty = licenseRing({ grade: 'A', checked: 0, inputs: 1, low: 0, medium: 0, high: 0, unknown: 0, licenseKinds: { osi: 0, other: 0, unknown: 0 } });
  assert.deepEqual([...empty.querySelectorAll('svg path')].map(path => path.getAttribute('data-band')), ['none']);
  assert.ok([...empty.querySelectorAll<HTMLElement>('.license-legend > div')].every(row => row.title === ''));
  const older = licenseRing({ grade: 'A', checked: 3, inputs: 1, low: 0, medium: 0, high: 0, unknown: 0 });
  assert.equal(older.getAttribute('aria-label'), 'No license data for this commit.');
  assert.equal(older.querySelectorAll('.license-legend > div').length, 0);
});
