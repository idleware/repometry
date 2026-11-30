import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Finding } from '../../main/ts/report/json/wire/domain-types.js';
import type { PublicHistoryEntry } from '../../main/ts/report/json/wire/public-history-model.js';
import { loadDependencies, loadedDependencies } from '../../main/ts/report/html/app/viewer-dependency-data.js';
import type { DependencyInput, DependencyPackage } from '../../main/ts/report/html/app/viewer-dependency-data.js';
import { columnSpecs, dependencyRows, dependencyTotals, directness, filterRows, findRow, flaggedPackages, groupKey, groupOptions,
  groupsLabel, inGroups, sharedName, showOptions } from '../../main/ts/report/html/app/viewer-dependency-rows.js';
import { labelSets } from '../../main/ts/report/html/app/viewer-dependency-ring.js';
import { metricValue } from '../../main/ts/report/html/app/viewer-metrics.js';
import { href, readRoute } from '../../main/ts/report/html/app/viewer-route.js';
import { encodeDependencyAsset } from '../../main/ts/report/json/wire/dependency-table.js';
import { dependenciesSchema } from '../../main/ts/report/json/wire/inspection-details-model.js';
import type { DependencyAsset } from '../../main/ts/report/json/wire/inspection-details-model.js';

const sha = 'a'.repeat(40);

const item = (name: string, extra: Partial<DependencyPackage> = {}): DependencyPackage =>
  ({ name, licenseKind: 'osi', license: 'MIT', groups: [], line: 1, endLine: 2, ...extra });

/** An npm lockfile records neither directness nor edges; a Composer lockfile records both. */
const npm: DependencyInput = { path: 'assets/package-lock.json', ecosystem: 'npm', facts: ['integrity', 'installScripts', 'deprecated', 'license'], packages: [
  item('esbuild', { version: '0.24.2', groups: ['dev'], installScripts: true, hasIntegrity: true }),
  item('fsevents', { groups: ['dev', 'optional'], licenseKind: 'unknown', license: undefined, hasIntegrity: true }),
  item('alpinejs', { version: '3.14.8', hasIntegrity: true }),
  item('psr/log'),
] };
const composer: DependencyInput = { path: 'composer.lock', facts: ['direct', 'edges', 'license'], packages: [
  item('symfony/console', { id: 'c', direct: true, groups: ['packages'] }),
  item('symfony/string', { id: 's', direct: false, groups: ['packages'] }),
  item('symfony/polyfill-intl-grapheme', { id: 'g', direct: false, groups: ['packages'] }),
  item('psr/log', { id: 'l', direct: false, groups: ['packages-dev'] }),
], lockfile: { ecosystem: 'Composer', roots: ['root'], edges: [{ from: 'root', to: 'c' }, { from: 'c', to: 's' }, { from: 's', to: 'g' }] } };

const finding = (path: string, anchor: string, level: Finding['level'], category: Finding['category'] = 'legal'): Finding =>
  ({ tool: 'repometry', rule: 'license', category, level, message: `${anchor} is flagged`, path, anchor });

const findings = [
  finding('assets/package-lock.json', 'fsevents', 'medium'), finding('assets/package-lock.json', 'fsevents', 'high'),
  finding('composer.lock', 'fsevents', 'low'), finding('assets/package-lock.json', 'alpinejs', 'high', 'security'),
  finding('assets/package-lock.json', '(file)', 'high'),
];

const byName = (rows: ReturnType<typeof dependencyRows>, name: string, path?: string) =>
  rows.find(row => row.item.name === name && (path === undefined || row.input.path === path))!;

test('a package carries the legal findings anchored to its own lockfile and name only', () => {
  const rows = dependencyRows({ inputs: [npm, composer] }, findings);
  assert.deepEqual(byName(rows, 'fsevents').findings.map(item => item.level), ['medium', 'high']);
  assert.equal(byName(rows, 'alpinejs').findings.length, 0);
  assert.equal(byName(rows, 'psr/log', 'composer.lock').findings.length, 0);
  assert.deepEqual(rows.map(row => row.item.name).slice(0, 3), ['alpinejs', 'esbuild', 'fsevents']);
  assert.deepEqual(flaggedPackages(findings, new Set([npm.path])).map(entry => [entry.name, entry.worst.level]), [['fsevents', 'high']]);
});

test('directness reads Direct, via the direct dependency along the graph, or not recorded', () => {
  const rows = dependencyRows({ inputs: [npm, composer] }, []);
  assert.deepEqual(directness(byName(rows, 'symfony/console')), { kind: 'direct' });
  assert.deepEqual(byName(rows, 'symfony/polyfill-intl-grapheme').chain, ['symfony/console', 'symfony/string', 'symfony/polyfill-intl-grapheme']);
  assert.deepEqual(directness(byName(rows, 'symfony/polyfill-intl-grapheme')), { kind: 'via', through: 'symfony/console' });
  assert.deepEqual(directness(byName(rows, 'psr/log', 'composer.lock')), { kind: 'indirect' });
  assert.deepEqual(directness(byName(rows, 'esbuild')), { kind: 'unrecorded' });
  assert.deepEqual(dependencyTotals(rows, [npm, composer]).direct, 1);
  assert.equal(dependencyTotals(rows, [npm]).direct, undefined);
});

test('groups: nothing ticked shows all; ticking narrows that lockfile alone, and any ticked label keeps a package', () => {
  const rows = dependencyRows({ inputs: [npm, composer] }, []);
  const names = (chosen: string[]) => rows.filter(inGroups(new Set(chosen))).map(row => `${row.input.path === npm.path ? 'n' : 'c'}:${row.item.name}`);
  assert.equal(names([]).length, rows.length);
  const optional = names([groupKey(npm.path, 'optional')]);
  assert.ok(optional.includes('n:fsevents') && !optional.includes('n:esbuild') && !optional.includes('n:alpinejs'));
  assert.equal(optional.filter(name => name.startsWith('c:')).length, composer.packages.length);
  const unlabelled = names([groupKey(npm.path, ''), groupKey(npm.path, 'dev')]);
  assert.ok(['n:alpinejs', 'n:esbuild', 'n:fsevents', 'n:psr/log'].every(name => unlabelled.includes(name)));
  const options = groupOptions([npm, composer]);
  assert.deepEqual(options.filter(option => option.input === npm).map(option => [option.label, option.count]), [['', 2], ['dev', 2], ['optional', 1]]);
  const pick = (...labels: string[]) => options.filter(option => option.input === npm && labels.includes(option.label));
  assert.equal(groupsLabel(pick('', 'dev'), true), 'npm: no label, dev');
  assert.equal(groupsLabel(pick('', 'dev'), false), 'no label, dev');
  assert.equal(groupsLabel(pick('', 'dev', 'optional'), true), '3 groups');
  assert.equal(groupsLabel([], true), 'All groups');
});

test('the view switch, the search and the groups combine; a link finds its package by lockfile where the name is shared', () => {
  const rows = dependencyRows({ inputs: [npm, composer] }, findings);
  const names = (filter: Parameters<typeof filterRows>[1]) => filterRows(rows, filter).map(row => row.item.name);
  assert.deepEqual(names({ show: 'direct', query: '', groups: new Set() }), ['symfony/console']);
  assert.deepEqual(names({ show: 'findings', query: '', groups: new Set() }), ['fsevents']);
  assert.deepEqual(names({ query: ' 0.24 ', groups: new Set() }), ['esbuild']);
  assert.deepEqual(names({ query: 'mit', groups: new Set([groupKey(composer.path, 'packages-dev')]) }).filter(name => name.startsWith('symfony')), []);
  const shared = findRow(rows, 'psr/log', 'composer.lock')!;
  assert.equal(shared.input, composer);
  assert.equal(findRow(rows, 'psr/log', 'nowhere.lock')?.item.name, 'psr/log');
  assert.ok(sharedName(rows, shared) && !sharedName(rows, byName(rows, 'esbuild')));
});

test('a column no lockfile records is not offered; the lockfile sits under the name, its column off', () => {
  const ids = (inputs: DependencyInput[]) => columnSpecs(inputs).map(column => column.id);
  assert.ok(!ids([npm]).includes('direct') && !ids([npm]).includes('source'));
  assert.ok(ids([npm]).includes('scripts') && ids([npm]).includes('deprecated') && ids([npm]).includes('checksum'));
  const bare = { ...npm, path: 'yarn.lock', facts: [] };
  assert.ok(!ids([bare, composer]).includes('scripts'));
  assert.ok(ids([npm, composer]).includes('direct') && !ids([npm, composer]).includes('security' as never));
  const only = Object.fromEntries(columnSpecs([npm]).map(column => [column.id, column]));
  assert.equal(only.lockfile!.on, false);
  assert.deepEqual(columnSpecs([npm, composer]).filter(column => column.on).map(column => column.id),
    ['version', 'groups', 'direct', 'license', 'legal']);
});

test('the view switch offers Direct only where a lockfile records directness', () => {
  const labels = (inputs: DependencyInput[]) => showOptions(inputs).map(([, label]) => label);
  assert.deepEqual(labels([npm, composer]), ['All', 'Direct', 'With findings']);
  assert.deepEqual(labels([npm]), ['All', 'With findings']);
});

test('the Dependencies route carries its package, lockfile and view, and ignores an unknown view', () => {
  const link = href({ page: 'dependencies', sha, query: 'sym', package: '@scope/a', lockfile: 'composer.lock', show: 'findings' });
  assert.equal(link, `#dependencies?sha=${sha}&q=sym&package=%40scope%2Fa&lockfile=composer.lock&show=findings`);
  const back = readRoute(link, new Set([sha]), sha);
  assert.deepEqual([back.page, back.query, back.package, back.lockfile, back.show], ['dependencies', 'sym', '@scope/a', 'composer.lock', 'findings']);
  assert.equal(readRoute(`#dependencies?show=everything`, new Set([sha]), sha).show, undefined);
  assert.equal(readRoute('#overview?area=dependencies', new Set([sha]), sha).area, 'dependencies');
});

test('the summary without a direct count reads as not recorded, never as zero', () => {
  const report = (dependencies?: object) => ({ sha, dependencies } as unknown as PublicHistoryEntry);
  const counted = report({ total: 93, inputs: 1, withFindings: 3 });
  assert.equal(metricValue(counted, 'dependencies', undefined), 93);
  assert.equal(metricValue(counted, 'direct-dependencies', undefined), null);
  assert.equal(metricValue(report({ total: 5, direct: 0, inputs: 1, withFindings: 0 }), 'direct-dependencies', undefined), 0);
  assert.equal(metricValue(report(), 'lockfiles', undefined), null);
});

test('an inventory is fetched once per path, shared by commits, and a failed fetch is tried again', async t => {
  const input = { ...npm, ecosystem: 'npm', groups: [], licenseKinds: { osi: 3, other: 0, unknown: 1 } };
  const asset = encodeDependencyAsset({ schema: dependenciesSchema, inputs: [input] } as DependencyAsset);
  const requested: string[] = [];
  let fail = true;
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    requested.push(path);
    if (path.includes('broken') && fail) return new Response('Not found', { status: 404 });
    if (path.includes('garbled')) return new Response('not a dependency table');
    return new Response(asset);
  });
  const [first, second] = await Promise.all([loadDependencies('dependencies/one.json'), loadDependencies('dependencies/one.json')]);
  assert.equal(first, second);
  assert.deepEqual(first?.inputs.map(input => input.path), [npm.path]);
  // A flag a package leaves out reads "no" where the lockfile lists its fact, and stays unrecorded where it does not.
  const alpine = first?.inputs[0]!.packages.find(item => item.name === 'alpinejs');
  assert.equal(alpine?.installScripts, false);
  assert.equal(alpine?.direct, undefined);
  assert.equal(loadedDependencies('dependencies/one.json'), first);
  await loadDependencies('dependencies/two.txt');
  assert.equal(await loadDependencies('dependencies/broken'), null);
  fail = false;
  assert.ok(await loadDependencies('dependencies/broken'));
  assert.equal(await loadDependencies('dependencies/garbled.tsv'), null);
  assert.equal(await loadDependencies('../outside.json'), null);
  assert.deepEqual(requested, ['./dependencies/one.json', './dependencies/two.txt', './dependencies/broken', './dependencies/broken',
    './dependencies/garbled.tsv']);
});

test('the Overview ring counts each package once by its label set, labels as written, so the sectors sum to the packages', () => {
  const sets = labelSets({ inputs: [npm, composer] });
  assert.equal(sets.reduce((sum, set) => sum + set.count, 0), npm.packages.length + composer.packages.length);
  assert.deepEqual(sets.map(set => [set.name, set.count]),
    [['packages', 3], ['dev', 1], ['dev + optional', 1], ['packages-dev', 1], ['no label', 2]]);
});
