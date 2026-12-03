import { loadShell, resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Finding, QualitySummary } from '@repometry/report/internal/json/wire/domain-types.js';
import type { DirectoryMetrics, Metrics } from '@repometry/report/internal/json/wire/file-metrics-model.js';
import { fileMetricsSchema } from '@repometry/report/internal/json/wire/file-metrics-model.js';
import { dependenciesSchema } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import type { DependencyAsset, InspectionDetails } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import { encodeDependencies, servedInventory } from './helpers/dependency-files.js';
import { overviewStub, renderOverviewHotspots } from '@repometry/report/internal/html/app/viewer-overview-hotspots.js';

const sha = 'd'.repeat(40);

const file = (path: string, extra: Partial<Metrics> = {}): Metrics =>
  ({ path, lines: 100, functions: 2, complexity: null, lineCoverage: null, diagnosticCount: 0, ...extra });

const folder = (path: string, lines: number): DirectoryMetrics =>
  ({ ...file(path, { lines }), files: 2, sizeMeasuredFiles: 2, coverageMeasuredFiles: 0 });

const complexity = (maximum: number) => ({ sum: maximum, maximum, measuredFunctions: 2 });

type Hotspots = InspectionDetails['metrics']['hotspots'];

const details = (extra: { files?: Metrics[]; directories?: DirectoryMetrics[]; hotspots?: Partial<Hotspots>; findings?: Finding[];
  licenseInputs?: InspectionDetails['licenseInputs'] } = {}): InspectionDetails => ({
  metrics: {
    schema: fileMetricsSchema, generatedAt: '2026-03-01T10:00:00Z', status: 'complete', files: extra.files ?? [],
    directories: extra.directories ?? [], unassignedDiagnostics: 0,
    hotspots: { complexity: [], missedLines: [], ...extra.hotspots },
    languages: [{ id: 'typescript', label: 'TypeScript', analysed: true }],
  } as unknown as InspectionDetails['metrics'],
  functions: [],
  diagnostics: [],
  ...extra.findings ? { findings: extra.findings } : {},
  ...extra.licenseInputs ? { licenseInputs: extra.licenseInputs } : {},
});

const files = [
  file('src/core/engine.ts', { lines: 400, complexity: complexity(60), language: 0, quality: { codeLines: 350 } }),
  file('src/util.ts', { lines: 120, complexity: complexity(8), language: 0, quality: { codeLines: 90 } }),
  file('index.ts', { lines: 30, complexity: complexity(3), language: 0, quality: { codeLines: 20 } }),
];
const directories = [folder('src', 520), folder('src/core', 400)];

const finding = (path: string | undefined, level: Finding['level'], category: Finding['category'] = 'security', anchor?: string): Finding =>
  ({ tool: 'scanner', rule: 'rule', category, level, message: `${anchor ?? path} is flagged at ${level}`, ...path ? { path } : {},
    ...anchor ? { anchor } : {} });

const byId = (id: string) => document.getElementById(id)!;

/** The ranking as a reader sees it: each row's name, its folder, its chip, and where it leads. */
function rows() {
  return [...byId('overview-hotspot-list').querySelectorAll('li')].map(row => ({
    name: row.querySelector('strong')!.textContent,
    folder: row.querySelector('small')?.textContent ?? '',
    chip: row.querySelector('a > span:last-child')!.textContent,
    href: row.querySelector('a')!.getAttribute('href'),
  }));
}

const heading = () => byId('overview-hotspots-title');
const allLink = () => byId('all-hotspots') as HTMLAnchorElement;
const notice = () => byId('overview-hotspot-list').querySelector('[role="status"]')?.textContent ?? null;

beforeEach(() => {
  resetDom();
  loadShell();
});

test('maintainability ranks the five most complex files, each linked to its page, beside the compact map', () => {
  renderOverviewHotspots(details({ files, directories, hotspots: { complexity: ['src/core/engine.ts', 'src/util.ts', 'index.ts'] } }), sha,
    'debt', true);
  assert.equal(heading().textContent, 'Maintainability hotspots');
  assert.equal(heading().parentElement!.hidden, false);
  assert.equal(allLink().getAttribute('href'), `#hotspots?sha=${sha}`);
  assert.equal(allLink().hidden, false);
  assert.deepEqual(rows(), [
    { name: 'engine.ts', folder: 'src/core', chip: '60', href: `#metrics?sha=${sha}&dir=src%2Fcore&file=src%2Fcore%2Fengine.ts` },
    { name: 'util.ts', folder: 'src', chip: '8', href: `#metrics?sha=${sha}&dir=src&file=src%2Futil.ts` },
    { name: 'index.ts', folder: '', chip: '3', href: `#metrics?sha=${sha}&file=index.ts` },
  ]);
  // The chips take the map's colour bands: the most complex file the hottest.
  const bands = [...byId('overview-hotspot-list').querySelectorAll<HTMLElement>('.chip')].map(chip => chip.dataset.band);
  assert.deepEqual(bands, ['4', '1', '0']);
  // The compact map draws a wedge for each folder and file, the folders leading to their own hotspots.
  const wedges = [...byId('overview-sunburst').querySelectorAll('a.fx-wedge')];
  assert.equal(wedges.length, 5);
  assert.equal(wedges.find(wedge => wedge.getAttribute('data-path') === 'src')!.getAttribute('href'), `#hotspots?sha=${sha}&dir=src`);
  assert.equal(byId('overview-sunburst').querySelector('.fx-sunburst-value'), null);
});

test('a ranked file the metrics no longer list shows a dash and no colour band', () => {
  renderOverviewHotspots(details({ files, directories, hotspots: { complexity: ['gone.ts'] } }), sha, 'complexity', true);
  assert.deepEqual(rows().map(row => row.chip), ['—']);
  assert.equal(byId('overview-hotspot-list').querySelector<HTMLElement>('.chip')!.dataset.band, undefined);
});

test('the ranking keeps to five files', () => {
  const many = Array.from({ length: 7 }, (_, index) => file(`f${index}.ts`, { complexity: complexity(10 - index) }));
  renderOverviewHotspots(details({ files: many, hotspots: { complexity: many.map(entry => entry.path) } }), sha, 'debt', true);
  assert.deepEqual(rows().map(row => row.name), ['f0.ts', 'f1.ts', 'f2.ts', 'f3.ts', 'f4.ts']);
});

test('cognitive complexity and duplication rank by their own hotspots', () => {
  renderOverviewHotspots(details({ files: [file('a.ts', { quality: { cognitiveComplexity: 14 } })], hotspots: { cognitive: ['a.ts'] } }), sha,
    'cognitive', true);
  assert.equal(heading().textContent, 'Cognitive complexity hotspots');
  assert.deepEqual(rows().map(row => row.chip), ['14']);
  renderOverviewHotspots(details({ files: [file('a.ts', { quality: { duplication: { duplicatedLines: 12, codeLines: 80 } } })],
    hotspots: { duplication: ['a.ts'] } }), sha, 'duplication', true);
  assert.equal(heading().textContent, 'Duplication hotspots');
  assert.deepEqual(rows().map(row => row.chip), ['12']);
  // An inspection made before these rankings has none: the list says so.
  renderOverviewHotspots(details({ files: [file('a.ts')] }), sha, 'cognitive', true);
  assert.equal(notice(), 'No files in this ranking.');
});

test('coverage ranks the files by uncovered lines', () => {
  const measured = [file('src/a.ts', { lineCoverage: { covered: 10, total: 50 } }), file('src/b.ts', { lineCoverage: { covered: 45, total: 50 } })];
  renderOverviewHotspots(details({ files: measured, hotspots: { missedLines: ['src/a.ts', 'src/b.ts'] } }), sha, 'coverage', true);
  assert.equal(heading().textContent, 'Coverage hotspots');
  assert.deepEqual(rows().map(row => [row.name, row.chip]), [['a.ts', '40'], ['b.ts', '5']]);
  // Coverage takes the grade steps, as its mark does: 20% covered is an F, 90% still an A.
  const chips = [...byId('overview-hotspot-list').querySelectorAll<HTMLElement>('.chip')];
  assert.deepEqual(chips.map(chip => [chip.classList.contains('chip-level'), chip.dataset.level, chip.dataset.band]), [[true, '4', undefined], [true, '0', undefined]]);
});

test('coverage without a report leaves the grey map alone, with no heading and no list', () => {
  renderOverviewHotspots(details({ files }), sha, 'coverage', true);
  assert.equal(heading().parentElement!.hidden, true);
  assert.equal(byId('overview-hotspot-list').children.length, 0);
  assert.ok(byId('overview-sunburst').querySelector('.fx-sunburst'));
  // Measured but with nothing uncovered, the ranking is empty, and says so.
  renderOverviewHotspots(details({ files: [file('a.ts', { lineCoverage: { covered: 5, total: 5 } })] }), sha, 'coverage', true);
  assert.equal(heading().parentElement!.hidden, false);
  assert.equal(notice(), 'No files in this ranking.');
});

test('security ranks files by their worst finding, then by how many they have, and leads to their findings', () => {
  const findings = [
    finding('src/b.ts', 'medium'), finding('src/b.ts', 'low', 'secret'),
    finding('src/a.ts', 'medium', 'dependency'),
    finding('src/c.ts', 'critical', 'infrastructure'),
    finding('src/d.ts', 'unknown'),
    // Not security: style findings and findings without a file stay out.
    finding('src/e.ts', 'high', 'lint'), finding(undefined, 'high'),
  ];
  renderOverviewHotspots(details({ files, directories, findings }), sha, 'security', true);
  assert.equal(heading().textContent, 'Security hotspots');
  assert.equal(allLink().getAttribute('href'), `#issues?sha=${sha}`);
  assert.equal(allLink().hidden, false);
  assert.deepEqual(rows().map(row => [row.name, row.chip, row.href]), [
    ['c.ts', 'F', `#issues?sha=${sha}&q=src%2Fc.ts`],
    ['b.ts', 'C', `#issues?sha=${sha}&q=src%2Fb.ts`],
    ['a.ts', 'C', `#issues?sha=${sha}&q=src%2Fa.ts`],
    ['d.ts', 'B', `#issues?sha=${sha}&q=src%2Fd.ts`],
  ]);
  const chips = [...byId('overview-hotspot-list').querySelectorAll<HTMLElement>('.chip-level')];
  assert.deepEqual(chips.map(chip => chip.title), ['Critical risk · 1 finding', 'Medium risk · 2 findings', 'Medium risk · 1 finding',
    'Low risk · 1 finding']);
  assert.deepEqual(chips.map(chip => chip.dataset.level), ['4', '2', '2', '1']);
  // The map colours each file by its worst level, as the chips do.
  assert.equal(byId('overview-sunburst').querySelector<HTMLElement>('.fx-sunburst')!.dataset.palette, 'grade');
});

test('a clean scan says there are no security findings', () => {
  renderOverviewHotspots(details({ files, findings: [finding('a.ts', 'high', 'lint')] }), sha, 'security', true);
  assert.equal(notice(), 'No security findings.');
});

test('without a scanner report security shows the map in grey alone, with no link to findings', () => {
  renderOverviewHotspots(details({ files, directories }), sha, 'security', false);
  assert.equal(heading().parentElement!.hidden, true);
  assert.equal(allLink().hidden, true);
  assert.equal(byId('overview-hotspot-list').children.length, 0);
  assert.equal(byId('overview-sunburst').querySelector<HTMLElement>('.fx-sunburst')!.dataset.palette, 'none');
});

const legal = (extra: Partial<NonNullable<QualitySummary['legal']>> = {}): NonNullable<QualitySummary['legal']> =>
  ({ grade: 'D', checked: 10, inputs: 1, low: 1, medium: 0, high: 1, unknown: 0, licenseKinds: { osi: 8, other: 1, unknown: 1 }, ...extra });

test('legal lists the flagged dependencies, the most severe first, each leading to its findings', () => {
  const findings = [
    finding('package-lock.json', 'low', 'legal', 'left-pad'),
    finding('package-lock.json', 'high', 'legal', 'gpl-thing'),
    finding('go.sum', 'low', 'legal', 'agpl-lib'),
    // A finding about the lockfile itself names no dependency.
    finding('package-lock.json', 'high', 'legal', '(file)'),
    finding('package-lock.json', 'high', 'legal'),
  ];
  renderOverviewHotspots(details({ findings }), sha, 'legal', true, legal());
  assert.equal(heading().textContent, 'Flagged dependencies');
  assert.equal(allLink().getAttribute('href'), `#issues?sha=${sha}&category=legal`);
  assert.deepEqual(rows(), [
    { name: 'gpl-thing', folder: 'package-lock.json', chip: 'D', href: `#issues?sha=${sha}&q=gpl-thing&category=legal` },
    { name: 'agpl-lib', folder: 'go.sum', chip: 'B', href: `#issues?sha=${sha}&q=agpl-lib&category=legal` },
    { name: 'left-pad', folder: 'package-lock.json', chip: 'B', href: `#issues?sha=${sha}&q=left-pad&category=legal` },
  ]);
  assert.equal(byId('overview-hotspot-list').querySelector<HTMLElement>('.chip-level')!.title, 'gpl-thing is flagged at high');
  // The ring beside it splits the checked dependencies by license kind.
  assert.equal(byId('overview-sunburst').querySelector('.license-map')!.getAttribute('aria-label'),
    'Dependencies by license: OSI-approved 8, Other 1, Unknown 1.');
});

test('legal without flagged dependencies says so, and without license data shows the grey ring alone', () => {
  renderOverviewHotspots(details(), sha, 'legal', true, legal({ high: 0, low: 0 }));
  assert.equal(notice(), 'No flagged dependencies.');
  assert.equal(allLink().hidden, false);
  renderOverviewHotspots(details(), sha, 'legal', true, undefined);
  assert.equal(heading().parentElement!.hidden, true);
  assert.equal(allLink().hidden, true);
  assert.equal(byId('overview-sunburst').querySelector('.license-map')!.getAttribute('aria-label'), 'No license data for this commit.');
});

const input = (path: string) => ({ path, checked: 3, unlabelled: 0, ecosystem: 'npm', groups: [], licenseKinds: { osi: 3, other: 0, unknown: 0 } });

const item = (name: string, advisories?: number[]) =>
  ({ name, licenseKind: 'osi' as const, license: 'MIT', groups: [], line: 1, endLine: 2, ...advisories ? { advisories } : {} });

/** A dependency file whose packages carry advisories, served to the viewer as the export does. */
function served(t: TestContext, path: string, inputs: { path: string; packages: ReturnType<typeof item>[] }[]): string {
  const asset = encodeDependencies({ schema: dependenciesSchema, advisories: [
    { id: 'GHSA-G', level: 'medium', fixed: [], summary: 'ReDoS in glob', url: 'https://osv.dev/vulnerability/GHSA-G' },
  ], inputs: inputs.map(entry => ({ ...entry, ecosystem: 'npm', facts: ['license'], groups: [],
    licenseKinds: { osi: entry.packages.length, other: 0, unknown: 0 } })),
  } as unknown as DependencyAsset);
  t.mock.method(globalThis, 'fetch', async (request: string) => servedInventory(asset)(request));
  return path;
}

const tick = () => new Promise(resolve => setTimeout(resolve, 20));

test('dependencies list the packages the Dependencies page shows with findings, advisories included, by their worst level', async t => {
  const findings = [
    finding('package-lock.json', 'low', 'legal', 'left-pad'),
    finding('package-lock.json', 'high', 'legal', 'gpl-thing'),
    finding('other/package-lock.json', 'medium', 'legal', 'gpl-thing'),
  ];
  const packages = [item('glob', [0]), item('gpl-thing'), item('left-pad'), item('plain')];
  const dependencyAsset = served(t, 'dependencies/one.json', [{ path: 'package-lock.json', packages }]);
  renderOverviewHotspots({ ...details({ findings, licenseInputs: [input('package-lock.json')] }), dependencyAsset }, sha, 'dependencies', true);
  assert.equal(heading().textContent, 'Packages with findings');
  assert.equal(allLink().getAttribute('href'), `#dependencies?sha=${sha}&show=findings`);
  await tick();
  assert.deepEqual(rows(), [
    { name: 'gpl-thing', folder: 'package-lock.json', chip: 'High', href: `#dependencies?sha=${sha}&package=gpl-thing` },
    { name: 'glob', folder: 'package-lock.json', chip: 'Medium', href: `#dependencies?sha=${sha}&package=glob` },
    { name: 'left-pad', folder: 'package-lock.json', chip: 'Low', href: `#dependencies?sha=${sha}&package=left-pad` },
  ]);
  const states = [...byId('overview-hotspot-list').querySelectorAll<HTMLElement>('.fx-state')];
  assert.deepEqual(states.map(state => [state.dataset.state, state.title]), [['high', 'gpl-thing is flagged at high'], ['medium', ''],
    ['low', 'left-pad is flagged at low']]);
  // Drawn again, the file already loaded fills the list at once; with several lockfiles each row names its own.
  renderOverviewHotspots({ ...details({ findings, licenseInputs: [input('package-lock.json'), input('other/package-lock.json')] }),
    dependencyAsset: served(t, 'dependencies/two.json', [{ path: 'package-lock.json', packages }, { path: 'other/package-lock.json', packages }]) },
  sha, 'dependencies', true);
  await tick();
  renderOverviewHotspots({ ...details({ findings, licenseInputs: [input('package-lock.json'), input('other/package-lock.json')] }),
    dependencyAsset: 'dependencies/two.json' }, sha, 'dependencies', true);
  assert.deepEqual(rows().map(row => row.href), [
    `#dependencies?sha=${sha}&package=gpl-thing&lockfile=package-lock.json`,
    `#dependencies?sha=${sha}&package=glob&lockfile=other%2Fpackage-lock.json`,
    `#dependencies?sha=${sha}&package=glob&lockfile=package-lock.json`,
    `#dependencies?sha=${sha}&package=gpl-thing&lockfile=other%2Fpackage-lock.json`,
    `#dependencies?sha=${sha}&package=left-pad&lockfile=package-lock.json`,
  ]);
});

test('dependencies without findings say so, and without an inventory show the ring alone', async t => {
  const dependencyAsset = served(t, 'dependencies/clean.json', [{ path: 'package-lock.json', packages: [item('plain')] }]);
  renderOverviewHotspots({ ...details({ licenseInputs: [input('package-lock.json')] }), dependencyAsset }, sha, 'dependencies', true);
  await tick();
  assert.equal(notice(), 'No packages with findings.');
  // A list replaced before its file arrives is left alone.
  renderOverviewHotspots({ ...details({ licenseInputs: [input('package-lock.json')] }),
    dependencyAsset: served(t, 'dependencies/late.json', [{ path: 'package-lock.json', packages: [item('glob', [0])] }]) }, sha, 'dependencies', true);
  renderOverviewHotspots(details(), sha, 'dependencies', true);
  await tick();
  assert.equal(byId('overview-hotspot-list').childElementCount, 0);
  assert.equal(heading().parentElement!.hidden, true);
  assert.equal(allLink().hidden, true);
  assert.equal(byId('overview-sunburst').querySelector('.license-map')!.getAttribute('aria-label'), 'No dependency inventory for this commit.');
});

test('the Digest lists the largest files by code lines beside the language ring', () => {
  renderOverviewHotspots(details({ files: [...files, file('b.ts', { language: 0, quality: { codeLines: 90 } })] }), sha, 'code-lines', true);
  assert.equal(heading().textContent, 'Largest files');
  assert.equal(allLink().getAttribute('href'), `#metrics?sha=${sha}`);
  assert.equal(allLink().hidden, false);
  assert.deepEqual(rows().map(row => [row.name, row.chip]), [['engine.ts', '350'], ['b.ts', '90'], ['util.ts', '90'], ['index.ts', '20']]);
  assert.match(byId('overview-sunburst').querySelector('.license-map')!.getAttribute('aria-label')!, /^Code lines by language: TypeScript 100%/);
});

test('the Digest without code lines says so and hides the link to the files', () => {
  renderOverviewHotspots(details({ files: [file('README.md')] }), sha, 'code-lines', true);
  assert.equal(notice(), 'No code lines in this inspection.');
  assert.equal(allLink().hidden, true);
  // Code lines only in a lockfile are no code: the ring has nothing to show, and neither has the list.
  renderOverviewHotspots(details({ files: [file('package-lock.json', { quality: { codeLines: 900 } })] }), sha, 'code-lines', true);
  assert.equal(notice(), 'No code lines in this inspection.');
});

test('on a first visit placeholders hold the column while the inspection loads', () => {
  overviewStub(sha);
  assert.equal(byId('overview-hotspots').getAttribute('aria-busy'), 'true');
  assert.equal(allLink().getAttribute('href'), `#hotspots?sha=${sha}`);
  assert.ok(byId('overview-sunburst').querySelector('.fx-map-stub'));
  assert.equal(byId('overview-hotspot-list').querySelectorAll('.overview-hotspot-stub li').length, 5);
  assert.equal(byId('overview-hotspots').classList.contains('overview-stale'), false);
});

test('a map and ranking already on screen stay dimmed while the next inspection loads, until it replaces them', () => {
  const shown = details({ files, directories, hotspots: { complexity: ['src/util.ts'] } });
  renderOverviewHotspots(shown, sha, 'debt', true);
  overviewStub('e'.repeat(40));
  const aside = byId('overview-hotspots');
  assert.equal(aside.getAttribute('aria-busy'), 'true');
  assert.ok(aside.classList.contains('overview-stale'));
  assert.deepEqual(rows().map(row => row.name), ['util.ts']);
  assert.equal(byId('overview-sunburst').querySelector('.fx-map-stub'), null);
  renderOverviewHotspots(shown, sha, 'debt', true);
  assert.equal(aside.hasAttribute('aria-busy'), false);
  assert.equal(aside.classList.contains('overview-stale'), false);
});

test('switching the compact map to tiles redraws it in place', () => {
  renderOverviewHotspots(details({ files, directories, hotspots: { complexity: ['src/util.ts'] } }), sha, 'debt', true);
  const group = byId('overview-sunburst').querySelector('[role="group"][aria-label="Map shape"]')!;
  const tiles = [...group.querySelectorAll('button')].find(button => button.textContent === 'Treemap')!;
  assert.equal(tiles.getAttribute('aria-pressed'), 'false');
  tiles.click();
  assert.equal(byId('overview-sunburst').querySelector<HTMLElement>('.fx-sunburst')!.dataset.shape, 'tiles');
  assert.ok(byId('overview-sunburst').querySelector('svg.fx-treemap'));
  // The choice is remembered: the next map opens as tiles.
  renderOverviewHotspots(details({ files, directories, hotspots: { complexity: ['src/util.ts'] } }), sha, 'debt', true);
  assert.equal(byId('overview-sunburst').querySelector<HTMLElement>('.fx-sunburst')!.dataset.shape, 'tiles');
});
