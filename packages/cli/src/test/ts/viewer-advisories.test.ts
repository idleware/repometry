import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Finding } from '../../main/ts/report/json/wire/domain-types.js';
import { advisoryColumns, advisoryRows, advisoryTotals, chainText, filterAdvisories, offersAdvisories, packageVersion,
  sortAdvisories } from '../../main/ts/report/html/app/viewer-advisory-rows.js';
import type { DependencyAdvisory, DependencyCounts, DependencyInventory, DependencyPackage } from '../../main/ts/report/html/app/viewer-dependency-data.js';
import { dependencyRows } from '../../main/ts/report/html/app/viewer-dependency-rows.js';
import { advisoriesOnly } from '../../main/ts/report/html/app/viewer-overview-cards.js';
import { href, readRoute } from '../../main/ts/report/html/app/viewer-route.js';

const sha = 'b'.repeat(40);

const item = (name: string, extra: Partial<DependencyPackage> = {}): DependencyPackage =>
  ({ name, licenseKind: 'osi', license: 'MIT', groups: [], line: 1, endLine: 1, ...extra });

const advisory = (id: string, level: DependencyAdvisory['level'], extra: Partial<DependencyAdvisory> = {}): DependencyAdvisory =>
  ({ id, level, fixed: [], summary: `${id} summary`, url: `https://osv.dev/vulnerability/${id}`, ...extra });

/** GHSA-A hits glob twice (two lockfiles) and minimatch; the graph runs project → c8 → test-exclude → minimatch. */
const inventory: DependencyInventory = {
  advisories: [
    advisory('GHSA-A', 'high', { alias: 'CVE-2026-1', summary: 'Command injection in glob', fixed: ['10.5.0', '11.1.0'] }),
    advisory('GHSA-B', 'medium', { summary: 'ReDoS in minimatch' }),
    advisory('GHSA-C', 'critical', { alias: 'CVE-2026-3', summary: 'Prototype pollution' }),
    advisory('GHSA-D', 'high', { summary: 'Unused advisory' }),
    advisory('GHSA-E', 'medium', { alias: 'CVE-2026-5', summary: 'Another minimatch issue' }),
  ],
  inputs: [
    { path: 'package-lock.json', facts: ['direct', 'edges', 'license'], lockfile: { roots: ['root'], edges: [
      { from: 'root', to: 'c8' }, { from: 'c8', to: 'te' }, { from: 'te', to: 'mm' }, { from: 'root', to: 'glob' }] },
    packages: [
      item('c8', { id: 'c8', direct: true, version: '10.1.3' }),
      item('test-exclude', { id: 'te', direct: false, version: '7.0.1' }),
      item('minimatch', { id: 'mm', direct: false, version: '9.0.5', advisories: [1, 4] }),
      item('glob', { id: 'glob', direct: true, version: '10.4.5', advisories: [0] }),
    ] },
    { path: 'site/package-lock.json', facts: ['license'], packages: [
      item('glob', { version: '7.2.3', advisories: [0] }),
      item('minimist', { version: '1.2.5', advisories: [2] }),
    ] },
  ],
};

const checked: DependencyCounts = { total: 6, inputs: 2, withFindings: 4, advisoryStatus: 'checked', vulnerable: 4, advisoryUnchecked: 0 };

test('one row per advisory, joined to every package that links to it, an unlinked advisory left out', () => {
  const list = advisoryRows(inventory, dependencyRows(inventory, []));
  assert.deepEqual(list.map(row => row.label), ['CVE-2026-3', 'CVE-2026-1', 'CVE-2026-5', 'GHSA-B']);
  const glob = list.find(row => row.advisory.id === 'GHSA-A')!;
  assert.deepEqual(glob.packages.map(row => `${row.input.path}:${packageVersion(row)}`),
    ['package-lock.json:glob@10.4.5', 'site/package-lock.json:glob@7.2.3']);
  assert.deepEqual(list.find(row => row.advisory.id === 'GHSA-B')!.packages.map(packageVersion), ['minimatch@9.0.5']);
  assert.deepEqual(advisoryTotals(list), { advisories: 4, packages: 4, levels: [['critical', 1], ['high', 1], ['medium', 2]] });
});

test('the chain reads Direct, via the packages above, or nothing where the lockfile records no links', () => {
  const rows = dependencyRows(inventory, []);
  const find = (name: string, path: string) => rows.find(row => row.item.name === name && row.input.path === path)!;
  assert.equal(chainText(find('minimatch', 'package-lock.json')), 'via c8 → test-exclude');
  assert.equal(chainText(find('glob', 'package-lock.json')), 'Direct');
  assert.equal(chainText(find('glob', 'site/package-lock.json')), undefined);
});

test('the default order is the level, then the higher CVSS, then the label; a column sorts either way, ties by default', () => {
  const scored: DependencyInventory = { ...inventory, advisories: inventory.advisories!.map(entry =>
    entry.id === 'GHSA-B' ? { ...entry, cvss: 6.9 } : entry.id === 'GHSA-E' ? { ...entry, cvss: 5.3 } : entry) };
  const list = advisoryRows(scored, dependencyRows(scored, []));
  assert.deepEqual(list.map(row => row.advisory.id), ['GHSA-C', 'GHSA-A', 'GHSA-B', 'GHSA-E']);
  assert.deepEqual(sortAdvisories(list, 'cvss', false).map(row => row.advisory.id), ['GHSA-B', 'GHSA-E', 'GHSA-C', 'GHSA-A']);
  assert.deepEqual(sortAdvisories(list, 'level', false).map(row => row.advisory.id), ['GHSA-B', 'GHSA-E', 'GHSA-A', 'GHSA-C']);
  assert.deepEqual(sortAdvisories(list, 'advisory', true).map(row => row.label), ['CVE-2026-1', 'CVE-2026-3', 'CVE-2026-5', 'GHSA-B']);
});

test('the filter matches the CVE or id, an affected package or the summary, ignoring case', () => {
  const list = advisoryRows(inventory, dependencyRows(inventory, []));
  const ids = (query: string) => filterAdvisories(list, query).map(row => row.advisory.id);
  assert.deepEqual(ids('cve-2026-1'), ['GHSA-A']);
  assert.deepEqual(ids('ghsa-b'), ['GHSA-B']);
  assert.deepEqual(ids('MINIMATCH'), ['GHSA-E', 'GHSA-B']);
  assert.deepEqual(ids('minimist'), ['GHSA-C']);
  assert.deepEqual(ids('pollution'), ['GHSA-C']);
  assert.deepEqual(ids('  '), list.map(row => row.advisory.id));
  assert.deepEqual(ids('nothing'), []);
});

test('the view is offered only where advisories were checked and some package links to one', () => {
  assert.equal(offersAdvisories(checked, inventory), true);
  assert.equal(offersAdvisories(undefined, inventory), false);
  assert.equal(offersAdvisories({ ...checked, advisoryStatus: 'not-checked', vulnerable: undefined }, inventory), false);
  const unlinked: DependencyInventory = { ...inventory, inputs: inventory.inputs.map(input =>
    ({ ...input, packages: input.packages.map(({ advisories, ...entry }) => entry) })) };
  assert.equal(offersAdvisories(checked, unlinked), false);
  assert.equal(offersAdvisories(checked, { inputs: inventory.inputs }), false);
});

test('CVSS is a column only where some advisory has a score; the chain only where some lockfile records links', () => {
  const ids = (source: DependencyInventory) => advisoryColumns(advisoryRows(source, dependencyRows(source, []))).map(column => column.id);
  assert.deepEqual(ids(inventory), ['advisory', 'level', 'package', 'fixed', 'chain', 'summary']);
  const scored = { ...inventory, advisories: inventory.advisories!.map((entry, index) => index === 0 ? { ...entry, cvss: 6.3 } : entry) };
  assert.deepEqual(ids(scored), ['advisory', 'level', 'cvss', 'package', 'fixed', 'chain', 'summary']);
  const flat = { ...inventory, inputs: [inventory.inputs[1]!] };
  assert.deepEqual(ids(flat), ['advisory', 'level', 'package', 'fixed', 'summary']);
});

test('the Advisories view keeps its own place in the URL, on the Dependencies page only', () => {
  const link = href({ page: 'dependencies', sha, view: 'advisories', query: 'glob' });
  assert.equal(link, `#dependencies?sha=${sha}&view=advisories&q=glob`);
  const back = readRoute(link, new Set([sha]), sha);
  assert.deepEqual([back.page, back.view, back.query], ['dependencies', 'advisories', 'glob']);
  assert.equal(readRoute(`#dependencies?sha=${sha}&view=code-lines`, new Set([sha]), sha).view, undefined);
  assert.equal(readRoute(`#trends?sha=${sha}&view=advisories`, new Set([sha]), sha).view, undefined);
});

test('the Security card leads to the Advisories view only where every security finding is a known advisory', () => {
  const found = (tool: string, rule: string, category: Finding['category'] = 'security'): Finding =>
    ({ tool, rule, category, level: 'high', message: 'flagged' });
  const advisoryFinding = found('advisories', 'vulnerable-dependency');
  assert.equal(advisoriesOnly(checked, [advisoryFinding, found('licenses', 'denied-license', 'legal')]), true);
  assert.equal(advisoriesOnly(checked, [advisoryFinding, found('semgrep', 'sql-injection')]), false);
  assert.equal(advisoriesOnly(checked, [advisoryFinding, found('gitleaks', 'aws-key', 'secret')]), false);
  assert.equal(advisoriesOnly(checked, undefined), false);
  assert.equal(advisoriesOnly({ ...checked, vulnerable: 0 }, [advisoryFinding]), false);
  assert.equal(advisoriesOnly({ ...checked, advisoryStatus: 'not-checked', vulnerable: undefined }, [advisoryFinding]), false);
});
