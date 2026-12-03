import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Finding } from '@repometry/report/internal/json/wire/domain-types.js';
import type { PublicHistoryEntry } from '@repometry/report/internal/json/wire/public-history-model.js';
import { loadDependencies, loadedDependencies } from '@repometry/report/internal/html/app/viewer-dependency-data.js';
import type { DependencyAdvisory, DependencyCounts, DependencyInput, DependencyInventory, DependencyPackage } from '@repometry/report/internal/html/app/viewer-dependency-data.js';
import { advisoryLabel, advisoryNote, columnSpecs, findingLevels, findingsSort, dependencyRows, dependencyTotals, directness, filterRows, findRow,
  groupKey, groupOptions, groupsLabel, inGroups, packageRoute, showOptions } from '@repometry/report/internal/html/app/viewer-dependency-rows.js';
import { labelSets } from '@repometry/report/internal/html/app/viewer-dependency-ring.js';
import { metricValue } from '@repometry/report/internal/html/app/viewer-metrics.js';
import { href, readRoute } from '@repometry/report/internal/html/app/viewer-route.js';
import { encodeDependencies, partResponses, servedInventory } from './helpers/dependency-files.js';
import { dependenciesSchema } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import type { DependencyAsset } from '@repometry/report/internal/json/wire/inspection-details-model.js';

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
  // psr/log has no version in either lockfile, so its link names the lockfile; esbuild's name and version say it all.
  assert.deepEqual(packageRoute(rows, shared), { package: 'psr/log', lockfile: 'composer.lock' });
  assert.deepEqual(packageRoute(rows, byName(rows, 'esbuild')), { package: 'esbuild@0.24.2' });
});

test('a link names one row: name@version, the lockfile where another has the same, the line where one lockfile has it twice', () => {
  const web: DependencyInput = { path: 'package-lock.json', ecosystem: 'npm', facts: [], packages: [
    item('yargs-parser', { version: '21.1.1', line: 10 }), item('yargs-parser', { version: '22.0.0', line: 20 }),
    item('string-width', { version: '7.2.0', line: 30 }), item('string-width', { version: '7.2.0', line: 40 }),
    item('string-width', { version: '8.3.0', line: 50 }),
  ] };
  const site: DependencyInput = { ...web, path: 'site/package-lock.json', packages: [item('string-width', { version: '8.3.0', line: 5 })] };
  const rows = dependencyRows({ inputs: [web, site] }, []);
  const routes = rows.map(row => packageRoute(rows, row));
  assert.deepEqual(routes, [
    { package: 'string-width@7.2.0', line: 30 }, { package: 'string-width@7.2.0', line: 40 },
    { package: 'string-width@8.3.0', lockfile: 'package-lock.json' }, { package: 'string-width@8.3.0', lockfile: 'site/package-lock.json' },
    { package: 'yargs-parser@21.1.1' }, { package: 'yargs-parser@22.0.0' },
  ]);
  // Each link finds its own row through the URL and back.
  for (const [index, route] of routes.entries()) {
    const back = readRoute(href({ page: 'dependencies', sha, ...route }), new Set([sha]), sha);
    assert.equal(findRow(rows, back.package, back.lockfile, back.line), rows[index]);
  }
  assert.equal(href({ page: 'dependencies', sha, ...routes[1] }), `#dependencies?sha=${sha}&line=40&package=string-width@7.2.0`);
  // A link from before versions were in it names the package alone and opens its first row, in its lockfile where it gives one.
  assert.equal(findRow(rows, 'yargs-parser'), rows[4]);
  assert.equal(findRow(rows, 'string-width', 'site/package-lock.json'), rows[3]);
});

test('a column no lockfile records is not offered; the lockfile sits under the name, its column off', () => {
  const ids = (inputs: DependencyInput[]) => columnSpecs(inputs).map(column => column.id);
  assert.ok(!ids([npm]).includes('direct') && !ids([npm]).includes('source'));
  assert.ok(ids([npm]).includes('scripts') && ids([npm]).includes('deprecated') && ids([npm]).includes('checksum'));
  const bare = { ...npm, path: 'yarn.lock', facts: [] };
  assert.ok(!ids([bare, composer]).includes('scripts'));
  assert.ok(ids([npm, composer]).includes('direct'));
  const only = Object.fromEntries(columnSpecs([npm]).map(column => [column.id, column]));
  assert.equal(only.lockfile!.on, false);
  assert.deepEqual(columnSpecs([npm, composer]).filter(column => column.on).map(column => column.id),
    ['findings', 'version', 'groups', 'direct', 'license']);
});

test('the view switch offers Direct only where a lockfile records directness', () => {
  const labels = (inputs: DependencyInput[]) => showOptions(inputs).map(([, label]) => label);
  assert.deepEqual(labels([npm, composer]), ['All', 'Direct', 'With findings']);
  assert.deepEqual(labels([npm]), ['All', 'With findings']);
});

test('the Dependencies route carries its package, lockfile and view, and ignores an unknown view', () => {
  const link = href({ page: 'dependencies', sha, query: 'sym', package: '@scope/a', lockfile: 'composer.lock', show: 'findings' });
  assert.equal(link, `#dependencies?sha=${sha}&q=sym&package=@scope%2Fa&lockfile=composer.lock&show=findings`);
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
  const asset = encodeDependencies({ schema: dependenciesSchema, inputs: [input] } as DependencyAsset);
  const requested: string[] = [];
  let fail = true;
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    requested.push(path);
    if (path.includes('broken') && fail) return new Response('Not found', { status: 404 });
    if (path.includes('garbled')) return new Response('not a dependency table');
    return servedInventory(asset)(path);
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
  // The parts are fetched with the first index, and the indexes that list them again find them here.
  assert.deepEqual(requested, ['./dependencies/one.json', ...partResponses(asset).keys(), './dependencies/two.txt', './dependencies/broken',
    './dependencies/broken', './dependencies/garbled.tsv']);
});

test('a large inventory loads all its parts at once, and the next commit fetches only the parts that changed', async t => {
  const packages = Array.from({ length: 400 }, (_, index) => item(`package-${index}`, { version: '1.0.0', id: `p${index}`,
    line: index * 3 + 1, endLine: index * 3 + 2 }));
  const inventory = (list: readonly DependencyPackage[]) => encodeDependencies({ schema: dependenciesSchema, inputs: [{ path: 'yarn.lock',
    ecosystem: 'npm', facts: ['edges', 'license'], groups: [], licenseKinds: { osi: list.length, other: 0, unknown: 0 }, packages: list,
    lockfile: { format: 'yarn', ecosystem: 'npm', roots: ['root'], losses: [],
      edges: [{ from: 'root', to: 'p0' }, ...list.slice(1).map(({ id }, index) => ({ from: `p${index}`, to: id! }))] } }] } as DependencyAsset);
  const before = inventory(packages);
  const after = inventory(packages.map(entry => entry.name === 'package-200' ? { ...entry, version: '1.0.1' } : entry));
  const requested: string[] = [];
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    requested.push(path);
    const files = path.includes('after') ? after : before;
    return partResponses(before, after).get(path)?.() ?? new Response(files.index);
  });
  assert.ok(before.parts.size > 2);
  const first = (await loadDependencies('dependencies/before.tsv'))!;
  assert.deepEqual(requested, ['./dependencies/before.tsv', ...partResponses(before).keys()]);
  requested.length = 0;
  const second = (await loadDependencies('dependencies/after.tsv'))!;
  assert.deepEqual(requested, ['./dependencies/after.tsv', ...[...partResponses(after).keys()].filter(path => !partResponses(before).has(path))]);
  assert.equal(requested.length, 2);
  // The chain to a package runs through every part before it.
  const chain = (inventory: DependencyInventory) => dependencyRows(inventory, []).find(row => row.item.name === 'package-399')?.chain;
  assert.deepEqual(chain(first), packages.map(({ name }) => name));
  assert.deepEqual(chain(second), chain(first));
  assert.equal(second.inputs[0]!.packages.find(entry => entry.name === 'package-200')?.version, '1.0.1');
});

test('the Overview ring counts each package once by its label set, labels as written, so the sectors sum to the packages', () => {
  const sets = labelSets({ inputs: [npm, composer] });
  assert.equal(sets.reduce((sum, set) => sum + set.count, 0), npm.packages.length + composer.packages.length);
  assert.deepEqual(sets.map(set => [set.name, set.count]),
    [['packages', 3], ['dev', 1], ['dev + optional', 1], ['packages-dev', 1], ['no label', 2]]);
});

const advisory = (id: string, level: DependencyAdvisory['level'], alias?: string): DependencyAdvisory =>
  ({ id, ...alias ? { alias } : {}, level, fixed: [], summary: `${id} summary`, url: `https://osv.dev/vulnerability/${id}` });

/** lodash has two advisories and a legal finding; minimist one advisory alone; left-pad a legal finding alone. */
const audited: DependencyInventory = {
  advisories: [advisory('GHSA-1', 'medium'), advisory('GHSA-2', 'critical', 'CVE-2021-1'), advisory('GHSA-3', 'high'), advisory('GHSA-4', 'critical')],
  inputs: [{ path: 'package-lock.json', facts: ['license'], packages: [
    item('lodash', { advisories: [0, 1] }), item('minimist', { advisories: [3] }), item('qs', { advisories: [2] }),
    item('left-pad'), item('react'),
  ] }],
};
const auditFindings = [finding('package-lock.json', 'lodash', 'high'), finding('package-lock.json', 'left-pad', 'medium')];

test('a package carries its advisories, the most severe first, labelled by alias where there is one', () => {
  const rows = dependencyRows(audited, auditFindings);
  assert.deepEqual(byName(rows, 'lodash').advisories.map(advisoryLabel), ['CVE-2021-1', 'GHSA-1']);
  assert.deepEqual(byName(rows, 'react').advisories, []);
});

test('Findings is one column for legal findings and advisories, sorted by the most severe of either, then by how many', () => {
  const rows = dependencyRows(audited, auditFindings);
  assert.deepEqual(findingLevels(byName(rows, 'lodash')), ['critical', 'high', 'medium']);
  assert.deepEqual(findingLevels(byName(rows, 'react')), []);
  const order = [...rows].sort((a, b) => findingsSort(a) - findingsSort(b) || a.item.name.localeCompare(b.item.name)).map(row => row.item.name);
  assert.deepEqual(order, ['lodash', 'minimist', 'qs', 'left-pad', 'react']);
});

test('With findings counts a package with a legal finding or an advisory once, and the view switch agrees', () => {
  const rows = dependencyRows(audited, auditFindings);
  assert.equal(dependencyTotals(rows, audited.inputs).withFindings, 4);
  assert.deepEqual(filterRows(rows, { show: 'findings', query: '', groups: new Set() }).map(row => row.item.name),
    ['left-pad', 'lodash', 'minimist', 'qs']);
});

test('the advisory line says when the check ran and what it missed, or that it did not run, never with counts it did not make', () => {
  const counts = (extra: Partial<DependencyCounts>): DependencyCounts => ({ total: 5, inputs: 1, withFindings: 0, ...extra });
  assert.equal(advisoryNote(undefined), undefined);
  assert.equal(advisoryNote(counts({})), undefined);
  const checked = advisoryNote(counts({ advisoryStatus: 'checked', advisoryCheckedAt: '2026-11-30T12:00:00Z', vulnerable: 2 }))!;
  assert.match(checked, /^Advisories checked on .*2026\.$/);
  assert.match(advisoryNote(counts({ advisoryStatus: 'checked', advisoryCheckedAt: '2026-11-30T12:00:00Z', advisoryUnchecked: 1 }))!,
    /, 1 package not checked\.$/);
  assert.match(advisoryNote(counts({ advisoryStatus: 'checked', advisoryUnchecked: 3 }))!, /^Advisories checked, 3 packages not checked\.$/);
  const unchecked = advisoryNote(counts({ advisoryStatus: 'not-checked', vulnerable: 0, advisoryUnchecked: 0 }))!;
  assert.equal(unchecked, 'Advisories not checked.');
  assert.doesNotMatch(unchecked, /\d/);
  assert.equal(advisoryNote(counts({ advisoryStatus: 'not-checked', advisoryReason: 'the advisory database was offline.' })),
    'Advisories not checked: the advisory database was offline.');
});

test('an inventory keeps its advisories and each package\'s links to them', async t => {
  const input = { ...npm, ecosystem: 'npm', groups: [], licenseKinds: { osi: 3, other: 0, unknown: 1 },
    packages: npm.packages.map((entry, index) => index === 0 ? { ...entry, advisories: [0] } : entry) };
  const asset = encodeDependencies({ schema: dependenciesSchema, advisories: [advisory('GHSA-9', 'high', 'CVE-2024-9')], inputs: [input] } as DependencyAsset);
  t.mock.method(globalThis, 'fetch', async (path: string) => servedInventory(asset)(path));
  const inventory = (await loadDependencies('dependencies/advised.tsv'))!;
  assert.deepEqual(inventory.advisories?.map(advisoryLabel), ['CVE-2024-9']);
  assert.deepEqual(dependencyRows(inventory, []).find(row => row.item.name === 'esbuild')?.advisories.map(entry => entry.id), ['GHSA-9']);
});
