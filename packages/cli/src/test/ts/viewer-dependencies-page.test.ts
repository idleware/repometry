import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Finding } from '@repometry/report/internal/json/wire/domain-types.js';
import type { InspectionDetails } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import { dependenciesView } from '@repometry/report/internal/html/app/viewer-dependencies.js';
import type { DependencyRoute } from '@repometry/report/internal/html/app/viewer-dependencies.js';
import type { Links } from '@repometry/report/internal/html/app/viewer-dependency-aside.js';
import type { DependencyAdvisory, DependencyCounts, DependencyInput, DependencyInventory, DependencyPackage } from '@repometry/report/internal/html/app/viewer-dependency-data.js';
import { href, readRoute } from '@repometry/report/internal/html/app/viewer-route.js';

const sha = 'c'.repeat(40);
const links: Links = route => href({ ...route, sha });

const item = (name: string, extra: Partial<DependencyPackage> = {}): DependencyPackage =>
  ({ name, licenseKind: 'osi', license: 'MIT', groups: [], line: 1, endLine: 2, ...extra });

/** An npm lockfile records checksums, install scripts and deprecations but no directness; Composer records the graph. */
const npm: DependencyInput = { path: 'web/package-lock.json', ecosystem: 'npm', facts: ['integrity', 'installScripts', 'deprecated', 'license'],
  packages: [
    item('esbuild', { version: '0.24.2', groups: ['dev'], installScripts: true, hasIntegrity: true, source: 'registry', line: 40, advisories: [0] }),
    item('fsevents', { groups: ['dev', 'optional'], licenseKind: 'unknown', license: undefined, hasIntegrity: false, line: 12 }),
    item('left-pad', { version: '1.3.0', deprecated: 'Use String.prototype.padStart', hasIntegrity: true, line: 7 }),
    item('@scope/util', { version: '2.0.0', source: 'git', hasIntegrity: true, licenseKind: 'other', license: 'Custom', line: 3 }),
    item('psr/log', { version: '1.1.4', hasIntegrity: true, line: 30 }),
  ] };
const composer: DependencyInput = { path: 'composer.lock', facts: ['direct', 'edges', 'license'], packages: [
  item('symfony/console', { id: 'c', direct: true, version: '7.1.0', groups: ['packages'], line: 100 }),
  item('symfony/string', { id: 's', direct: false, version: '7.1.0', groups: ['packages'], line: 200 }),
  item('symfony/polyfill-intl-grapheme', { id: 'g', direct: false, version: '1.31.0', groups: ['packages'], line: 300 }),
  item('psr/log', { id: 'l', direct: false, version: '3.0.0', groups: ['packages-dev'], line: 400 }),
], lockfile: { ecosystem: 'Composer', roots: ['root'], edges: [{ from: 'root', to: 'c' }, { from: 'c', to: 's' }, { from: 's', to: 'g' }] } };

const advisories: DependencyAdvisory[] = [
  { id: 'GHSA-1', alias: 'CVE-2026-1', level: 'high', cvss: 7.5, fixed: ['0.25.0'], summary: 'Dev server reads any file', url: 'https://osv.dev/GHSA-1' },
];

const legal = (path: string, anchor: string, level: Finding['level'], message: string): Finding =>
  ({ tool: 'repometry', rule: 'license', category: 'legal', level, message, path, anchor });

const findings = [legal('composer.lock', 'symfony/string', 'medium', 'GPL-3.0-only is not allowed')];

const both: DependencyInventory = { inputs: [npm, composer], advisories };
const checked: DependencyCounts = { total: 9, inputs: 2, withFindings: 2, advisoryStatus: 'checked', advisoryCheckedAt: '2026-11-02T10:00:00Z',
  advisoryUnchecked: 2 };

const details = (found: readonly Finding[] = findings) => ({ findings: found }) as Partial<InspectionDetails> as InspectionDetails;

function render(inventory: DependencyInventory, route: DependencyRoute = {}, counts?: DependencyCounts, found?: readonly Finding[]): HTMLElement {
  resetDom(`http://localhost/#dependencies?sha=${sha}`);
  const view = dependenciesView(details(found), inventory, route, links, counts);
  document.body.append(view);
  return view;
}

const text = (node: Element | null | undefined) => node?.textContent ?? '';
const names = (view: HTMLElement) => [...view.querySelectorAll('tbody tr th a')].map(text);
const shownHeaders = (view: HTMLElement) => [...view.querySelectorAll<HTMLElement>('thead th')].filter(th => !th.hidden).map(text);
const result = (view: HTMLElement) => text(view.querySelector('.fx-results'));
const rowOf = (view: HTMLElement, name: string, lockfile?: string) => [...view.querySelectorAll('tbody tr')]
  .find(row => text(row.querySelector('th a')) === name && (lockfile === undefined || text(row.querySelector('.deps-name-lockfile')) === lockfile))!;

/** The side panel's facts: each label with its value and the quieter lines under it. */
function facts(scope: Element): Record<string, string[]> {
  const pairs: Record<string, string[]> = {};
  for (const pair of scope.querySelectorAll('dl > div')) pairs[text(pair.querySelector('dt'))] = [...pair.querySelectorAll('dd')].map(text);
  return pairs;
}

function type(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input'));
}

function tick(box: HTMLInputElement, checked: boolean): void {
  box.checked = checked;
  box.dispatchEvent(new Event('change'));
}

function toggleColumn(view: HTMLElement, label: string, checked: boolean): void {
  const toggle = [...view.querySelectorAll('.fx-columns:not(.fx-multi) .fx-column-toggle')].find(node => text(node) === label);
  assert.ok(toggle, `no ${label} toggle`);
  tick(toggle.querySelector('input')!, checked);
}

function clickButton(scope: Element, label: string): void {
  const button = [...scope.querySelectorAll('button')].find(node => text(node) === label);
  assert.ok(button, `no ${label} button`);
  button.click();
}

const sortHeader = (view: HTMLElement, label: string) => [...view.querySelectorAll('thead th')].find(th => text(th) === label)!;

/** Back to the default order, the package name ascending, which the page keeps between renders. */
function resetSort(view: HTMLElement): void {
  const header = sortHeader(view, 'Package');
  header.querySelector('button')!.click();
  if (header.getAttribute('aria-sort') !== 'ascending') header.querySelector('button')!.click();
}

test('a commit without a package list says whether it has no lockfile or an older inspection, and links the supported inputs', () => {
  const none = render({ inputs: [] }, {}, { total: 0, inputs: 0, withFindings: 0 });
  assert.match(text(none.querySelector('.deps-empty')), /^No dependency inventory for this commit: it has no lockfile and imports no SBOM\./);
  const anchor = none.querySelector<HTMLAnchorElement>('.deps-empty a')!;
  assert.equal(anchor.textContent, 'Supported lockfiles');
  assert.equal(anchor.target, '_blank');
  assert.match(anchor.getAttribute('href')!, /docs\/cli\.md#license-checks$/);
  assert.equal(none.querySelector('table'), null);

  const older = render({ inputs: [] });
  assert.match(text(older.querySelector('.deps-empty')), /^This inspection has no dependency data\. Inspections made with an earlier Repometry version/);
});

const unread: DependencyInput = { path: 'yarn.lock', facts: [], unverified: true, packages: [] };

test('lockfiles without a package say Repometry cannot read them yet, in the table\'s place and without the controls', () => {
  const view = render({ inputs: [unread] }, {}, { total: 0, inputs: 1, withFindings: 0 });
  assert.equal(text(view.querySelector('.deps-empty')), 'Repometry does not read yarn.lock yet, so its packages are not listed. Supported lockfiles');
  // Nothing to filter, show, sort or open: no field, no switch, no Columns menu, no table, no pager, no totals.
  for (const selector of ['input', '.fx-segmented', 'details', 'table', '.fx-pager', '.fx-results', 'aside']) assert.equal(view.querySelector(selector), null, selector);

  const several = render({ inputs: [unread, { ...unread, path: 'bun.lockb' }, { path: 'empty/package-lock.json', facts: ['edges'], packages: [] }] });
  assert.equal(text(several.querySelector('.deps-empty')), 'Repometry does not read yarn.lock and bun.lockb yet, so their packages are not listed. '
    + 'empty/package-lock.json lists no packages. Supported lockfiles');
});

test('beside a lockfile with packages, an unread one is named under the table and not as a lockfile without links', () => {
  const view = render({ inputs: [composer, unread] });
  assert.ok(view.querySelector('table'));
  assert.equal(text(view.querySelector('.fx-pager + .fx-note')), 'Repometry does not read yarn.lock yet, so its packages are not listed.');
});

test('the table lists every package by name, each linked to its details, with the lockfile under the name where there are several', () => {
  const view = render(both, {}, { total: 9, inputs: 2, withFindings: 1 });
  assert.deepEqual(names(view), ['@scope/util', 'esbuild', 'fsevents', 'left-pad', 'psr/log', 'psr/log', 'symfony/console',
    'symfony/polyfill-intl-grapheme', 'symfony/string']);
  assert.deepEqual(shownHeaders(view), ['Package', 'Findings', 'Version', 'Groups', 'Direct', 'License']);
  assert.equal(result(view), '9 packages');

  const scoped = rowOf(view, '@scope/util');
  assert.equal(text(scoped.querySelector('.fx-entry-folder')), '@scope/');
  assert.equal(text(scoped.querySelector('.fx-entry-name')), 'util');
  assert.equal(text(scoped.querySelector('.deps-name-lockfile')), 'web/package-lock.json');
  assert.equal(scoped.querySelector('th a')!.getAttribute('href'), `#dependencies?sha=${sha}&package=@scope%2Futil@2.0.0`);
  // A link names the package with its version, which tells the two lockfiles' psr/log apart.
  assert.equal(rowOf(view, 'psr/log', 'composer.lock').querySelector('th a')!.getAttribute('href'),
    `#dependencies?sha=${sha}&package=psr%2Flog@3.0.0`);

  // Without the advisory check there is no view switch, and the findings cell is no link.
  assert.equal(view.querySelector('[aria-label="View"]'), null);
  assert.equal(view.querySelector('a.deps-finding-cell'), null);
  // The npm lockfile has no dependency links; the note under the table names it.
  assert.equal(text(view.querySelector('.fx-pager + .fx-note')), 'This inspection has no dependency links for web/package-lock.json.');
});

test('the cells show the version, groups, directness and license as each lockfile records them', () => {
  const view = render(both, {}, undefined);
  const cells = (name: string, lockfile?: string) => [...rowOf(view, name, lockfile).querySelectorAll('td')].filter(cell => !cell.hidden).map(text);
  // Findings, Version, Groups, Direct, License.
  assert.deepEqual(cells('symfony/console'), ['', '7.1.0', 'packages', 'Direct', 'MIT']);
  assert.deepEqual(cells('symfony/string'), ['Medium1', '7.1.0', 'packages', 'via symfony/console', 'MIT']);
  assert.deepEqual(cells('psr/log', 'composer.lock'), ['', '3.0.0', 'packages-dev', 'Indirect', 'MIT']);
  assert.deepEqual(cells('fsevents'), ['', 'Not recorded', 'dev, optional', 'Not recorded', 'Not declared']);
  const via = rowOf(view, 'symfony/string').querySelector<HTMLElement>('.deps-via')!;
  assert.equal(via.title, 'via symfony/console');
  const finding = rowOf(view, 'symfony/string').querySelector<HTMLElement>('.deps-finding-cell')!;
  assert.equal(finding.title, '1 legal finding');
  assert.equal(finding.querySelector<HTMLElement>('.fx-state')!.dataset.state, 'medium');
  // Without the advisory check the advisories are still counted in the findings cell.
  assert.equal(rowOf(view, 'esbuild').querySelector<HTMLElement>('.deps-finding-cell')!.title, '1 advisory');
});

test('a lockfile fact shows as a tag on the name until its own column is turned on', () => {
  const view = render(both);
  const tags = (name: string) => [...rowOf(view, name).querySelectorAll('.fx-entry-tag')].map(text);
  assert.deepEqual(tags('esbuild'), ['Install script']);
  assert.deepEqual(tags('@scope/util'), ['Git']);
  assert.deepEqual(tags('left-pad'), ['Deprecated']);
  assert.deepEqual(tags('fsevents'), []);

  toggleColumn(view, 'Install scripts', true);
  assert.deepEqual(tags('esbuild'), []);
  assert.ok(shownHeaders(view).includes('Install scripts'));
  toggleColumn(view, 'Install scripts', false);
  assert.deepEqual(tags('esbuild'), ['Install script']);

  // With the Lockfile column on, the lockfile leaves the name's line for its own cell.
  toggleColumn(view, 'Lockfile', true);
  assert.equal(view.querySelector('.deps-name-lockfile'), null);
  assert.equal(text(rowOf(view, 'esbuild').querySelector('.deps-lockfile')), 'web/package-lock.json');
  toggleColumn(view, 'Lockfile', false);
});

test('every optional column fills its cells from the lockfile, or reads Not recorded where its format has no such fact', () => {
  const extra = ['Lockfile', 'Ecosystem', 'License kind', 'Source', 'Checksum', 'Install scripts', 'Deprecated', 'Lockfile line'];
  const view = render(both);
  for (const label of extra) toggleColumn(view, label, true);
  assert.deepEqual(shownHeaders(view), ['Package', 'Findings', 'Version', 'Groups', 'Lockfile', 'Ecosystem', 'Direct', 'License', 'License kind',
    'Source', 'Checksum', 'Install scripts', 'Deprecated', 'Lockfile line']);
  const cells = (name: string, lockfile?: string) => [...rowOf(view, name, lockfile).querySelectorAll('td')].map(text).slice(3);
  assert.deepEqual(cells('esbuild'), ['web/package-lock.json', 'npm', 'Not recorded', 'MIT', 'OSI-approved', 'Registry', 'Recorded', 'Yes', 'No', '40']);
  assert.deepEqual(cells('fsevents'), ['web/package-lock.json', 'npm', 'Not recorded', 'Not declared', 'Unknown', 'Not recorded', 'None', 'No', 'No', '12']);
  assert.deepEqual(cells('left-pad'), ['web/package-lock.json', 'npm', 'Not recorded', 'MIT', 'OSI-approved', 'Not recorded', 'Recorded', 'No', 'Yes', '7']);
  assert.deepEqual(cells('symfony/console'), ['composer.lock', 'Composer', 'Direct', 'MIT', 'OSI-approved', 'Not recorded', 'Not recorded',
    'Not recorded', 'Not recorded', '100']);
  // No tag repeats a column that is on.
  assert.equal(view.querySelectorAll('.fx-entry-tag').length, 0);

  // Each column sorts its own way; a tie falls back to the name.
  const sortBy = (label: string) => sortHeader(view, label).querySelector('button')!.click();
  sortBy('Lockfile line');
  assert.equal(sortHeader(view, 'Lockfile line').getAttribute('aria-sort'), 'ascending');
  assert.deepEqual(names(view).slice(0, 3), ['@scope/util', 'left-pad', 'fsevents']);
  sortBy('Lockfile line');
  assert.deepEqual(names(view).slice(0, 2), ['psr/log', 'symfony/polyfill-intl-grapheme']);
  sortBy('Direct');
  assert.deepEqual(names(view).slice(0, 2), ['symfony/console', 'symfony/polyfill-intl-grapheme']);
  sortBy('Ecosystem');
  assert.deepEqual(names(view).slice(0, 4), ['psr/log', 'symfony/console', 'symfony/polyfill-intl-grapheme', 'symfony/string']);
  sortBy('Install scripts');
  assert.equal(names(view)[0], '@scope/util');
  sortBy('Install scripts');
  assert.equal(names(view)[0], 'esbuild');
  for (const label of ['Version', 'Groups', 'Lockfile', 'License', 'License kind', 'Source', 'Checksum', 'Deprecated']) {
    sortBy(label);
    assert.equal(names(view).length, 9, label);
    assert.ok(sortHeader(view, label).hasAttribute('aria-sort'), label);
  }
  sortBy('Source');
  assert.deepEqual(names(view).slice(-2), ['@scope/util', 'esbuild']);
  // Turning off the column the table is sorted by sorts by the package again.
  toggleColumn(view, 'Source', false);
  assert.equal(sortHeader(view, 'Package').getAttribute('aria-sort'), 'ascending');
  for (const label of extra) toggleColumn(view, label, false);
});

test('the Findings column sorts the most severe first and the package header reverses the names', () => {
  const view = render(both);
  sortHeader(view, 'Findings').querySelector('button')!.click();
  assert.deepEqual(names(view).slice(0, 2), ['esbuild', 'symfony/string']);
  resetSort(view);
  assert.equal(names(view)[0], '@scope/util');
  sortHeader(view, 'Package').querySelector('button')!.click();
  assert.equal(sortHeader(view, 'Package').getAttribute('aria-sort'), 'descending');
  assert.deepEqual(names(view).slice(0, 2), ['symfony/string', 'symfony/polyfill-intl-grapheme']);
  resetSort(view);
});

test('the search narrows the list by name, version or license, and the URL follows it without a new history entry', () => {
  const view = render(both);
  const before = history.length;
  const input = view.querySelector<HTMLInputElement>('input[type="search"]')!;
  assert.equal(input.placeholder, 'Filter by package, version or license');
  type(input, 'symfony ');
  assert.deepEqual(names(view), ['symfony/console', 'symfony/polyfill-intl-grapheme', 'symfony/string']);
  assert.equal(result(view), '3 packages of 9');
  assert.equal(location.hash, `#dependencies?sha=${sha}&q=symfony`);
  assert.equal(history.length, before);

  type(input, 'custom');
  assert.deepEqual(names(view), ['@scope/util']);
  assert.equal(result(view), '1 package of 9');

  type(input, 'nothing-like-this');
  assert.equal(result(view), 'No packages match these filters.');
  assert.equal(view.querySelector<HTMLElement>('[role="region"][aria-label="Dependencies"]')!.hidden, true);
  const totals = view.querySelector('aside[aria-label="Dependency totals"]')!;
  assert.equal(facts(totals).Packages![0], '0');
});

test('a search from the URL opens the page already narrowed', () => {
  const view = render(both, { query: 'left' });
  assert.equal(view.querySelector<HTMLInputElement>('input[type="search"]')!.value, 'left');
  assert.deepEqual(names(view), ['left-pad']);
});

test('the Show switch narrows to direct packages or packages with findings, and the URL keeps the choice', () => {
  const view = render(both);
  const show = view.querySelector('[aria-label="Show"]')!;
  assert.deepEqual([...show.querySelectorAll('button')].map(text), ['All', 'Direct', 'With findings']);
  clickButton(show, 'Direct');
  assert.deepEqual(names(view), ['symfony/console']);
  assert.equal(location.hash, `#dependencies?sha=${sha}&show=direct`);
  clickButton(show, 'With findings');
  assert.deepEqual(names(view), ['esbuild', 'symfony/string']);
  assert.equal(location.hash, `#dependencies?sha=${sha}&show=findings`);
  clickButton(show, 'All');
  assert.equal(names(view).length, 9);
  assert.equal(location.hash, `#dependencies?sha=${sha}`);
});

test('without a lockfile that records directness there is no Direct segment, and a direct-only link shows everything', () => {
  const view = render({ inputs: [npm] }, { show: 'direct' });
  const show = view.querySelector('[aria-label="Show"]')!;
  assert.deepEqual([...show.querySelectorAll('button')].map(text), ['All', 'With findings']);
  assert.equal(show.querySelector('[aria-pressed="true"]')!.textContent, 'All');
  assert.equal(names(view).length, 5);
  assert.ok(!shownHeaders(view).includes('Direct'));
  // A single lockfile names itself in the panel and under no package name.
  assert.equal(text(view.querySelector('aside h2')), 'web/package-lock.json');
  assert.equal(view.querySelector('.deps-name-lockfile'), null);
  assert.deepEqual(facts(view.querySelector('aside')!).Direct, ['Not recorded']);
});

test('the Groups filter lists each lockfile\'s labels under its path and narrows that lockfile to the ticked ones', () => {
  const view = render(both);
  const groups = view.querySelector<HTMLDetailsElement>('details.deps-groups')!;
  assert.deepEqual([...groups.querySelectorAll('.deps-groups-head')].map(head => [...head.children].map(text)),
    [['web/package-lock.json', 'npm'], ['composer.lock', 'Composer']]);
  const option = (lockfile: string, label: string) => {
    const heads = [...groups.querySelectorAll('.deps-groups-head')];
    let inside = false;
    for (const node of groups.querySelector('.fx-column-toggles')!.children) {
      if (node.classList.contains('deps-groups-head')) inside = text(node.querySelector('code')) === lockfile;
      else if (inside && text(node.querySelector('.fx-multi-name')) === label) return node.querySelector('input')!;
    }
    assert.fail(`no ${label} in ${lockfile} among ${heads.length} lockfiles`);
  };
  tick(option('composer.lock', 'packages-dev'), true);
  assert.equal(text(groups.querySelector('summary')), 'Composer: packages-dev');
  assert.deepEqual(names(view).filter(name => name.startsWith('symfony') || name === 'psr/log'), ['psr/log', 'psr/log']);
  assert.equal(result(view), '6 packages of 9');
  tick(option('web/package-lock.json', 'optional'), true);
  assert.deepEqual(names(view), ['fsevents', 'psr/log']);
  tick(option('web/package-lock.json', 'optional'), false);
  tick(option('composer.lock', 'packages-dev'), false);
  assert.equal(names(view).length, 9);
  assert.equal(text(groups.querySelector('summary')), 'All groups');
});

test('the totals count the packages in view, say which lockfiles record a fact, and link the Legal details', () => {
  const view = render(both, {}, checked);
  const aside = view.querySelector('aside[aria-label="Dependency totals"]')!;
  assert.equal(text(aside.querySelector('h2')), 'All lockfiles');
  const all = facts(aside);
  assert.deepEqual(all.Packages, ['9']);
  assert.deepEqual(all.Direct, ['1', 'Recorded in composer.lock only.']);
  assert.deepEqual(all.Lockfiles, ['2']);
  assert.deepEqual(all['With findings'], ['2']);
  assert.deepEqual(all['OSI-approved'], ['7']);
  assert.deepEqual(all['Other licenses'], ['1']);
  assert.deepEqual(all.Unknown, ['1']);
  assert.deepEqual(all['Install scripts'], ['1', 'Recorded in web/package-lock.json only.']);
  assert.deepEqual(all.Deprecated, ['1', 'Recorded in web/package-lock.json only.']);
  assert.deepEqual(all['Without checksum'], ['1', 'Recorded in web/package-lock.json only.']);
  assert.deepEqual(all['Not from a registry'], ['1', 'Recorded in web/package-lock.json only.']);
  assert.deepEqual([...aside.querySelectorAll('h3')].map(text), ['Licenses', 'Recorded in lockfiles']);
  const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(Date.parse('2026-11-02T10:00:00Z'));
  assert.equal(text(aside.querySelector('.deps-advisory-note')), `Advisories checked on ${day}, 2 packages not checked.`);
  const legalLink = [...aside.querySelectorAll('a')].find(anchor => anchor.textContent === 'License details in Legal')!;
  assert.equal(legalLink.getAttribute('href'), `#overview?sha=${sha}&area=legal`);
});

test('the totals leave out lockfile facts nothing records, and say why advisories were not checked', () => {
  const view = render({ inputs: [composer] }, {}, { total: 4, inputs: 1, withFindings: 0, advisoryStatus: 'not-checked', advisoryReason: 'offline.' });
  const aside = view.querySelector('aside')!;
  assert.deepEqual([...aside.querySelectorAll('h3')].map(text), ['Licenses']);
  assert.deepEqual(facts(aside).Direct, ['1']);
  assert.equal(text(aside.querySelector('.deps-advisory-note')), 'Advisories not checked: offline.');
  assert.equal(text(view.querySelector('.fx-pager + .fx-note')), '');
  assert.equal(view.querySelector<HTMLElement>('.fx-pager + .fx-note')!.hidden, true);
});

test('a chosen package is marked in the table, and its panel lists its facts, chain and findings with a way back', () => {
  const view = render(both, { package: 'symfony/string' }, undefined);
  const row = rowOf(view, 'symfony/string');
  assert.equal(row.querySelector('th a')!.getAttribute('aria-current'), 'true');
  assert.ok(row.hasAttribute('data-selected'));
  assert.equal(view.querySelectorAll('[aria-current]').length, 1);

  const aside = view.querySelector('aside[aria-label="Package details"]')!;
  assert.equal(text(aside.querySelector('h2')), 'symfony/string');
  assert.equal(text(aside.querySelector('.fx-aside-path')), 'composer.lock, line 200');
  const close = aside.querySelector<HTMLAnchorElement>('.fx-close')!;
  assert.equal(close.getAttribute('aria-label'), 'Close package details');
  assert.equal(close.getAttribute('href'), `#dependencies?sha=${sha}`);
  const all = facts(aside);
  assert.deepEqual(all.Version, ['7.1.0']);
  assert.deepEqual(all.Groups, ['packages']);
  assert.deepEqual(all.Direct, ['No']);
  assert.deepEqual(all.License, ['MIT', 'OSI-approved']);
  assert.deepEqual(all.Source, ['Not recorded']);
  assert.deepEqual(all.Checksum, ['Not recorded']);
  assert.deepEqual(all['Install scripts'], ['Not recorded']);
  assert.equal(all.Deprecated, undefined);
  assert.deepEqual([...aside.querySelectorAll('h3')].map(text), ['Chain', 'Findings']);
  assert.deepEqual([...aside.querySelectorAll('.deps-chain li')].map(text), ['Project', 'symfony/console', 'symfony/string']);
  const finding = aside.querySelector('.deps-findings li')!;
  assert.equal(text(finding.querySelector('.fx-state')), 'Medium');
  assert.equal(finding.querySelector<HTMLElement>('.fx-state')!.title, 'GPL-3.0-only is not allowed');
  assert.equal(finding.querySelector('a')!.getAttribute('href'), `#issues?sha=${sha}&q=symfony%2Fstring&category=legal`);
  const open = [...aside.querySelectorAll('.fx-aside-links a')].at(-1)!;
  assert.equal(text(open), 'Open composer.lock at line 200');
  assert.equal(open.getAttribute('href'), `#metrics?sha=${sha}&file=composer.lock&line=200`);
});

test('a filtered page keeps the chosen package in the URL as the search changes, a link from before in today\'s form', () => {
  const view = render(both, { package: 'psr/log', lockfile: 'web/package-lock.json' });
  assert.equal(text(view.querySelector('aside .fx-aside-path')), 'web/package-lock.json, line 30');
  type(view.querySelector<HTMLInputElement>('input[type="search"]')!, 'psr');
  assert.equal(location.hash, `#dependencies?sha=${sha}&q=psr&package=psr%2Flog@1.1.4`);
  // The close link keeps the search.
  assert.equal(view.querySelector('aside .fx-close')!.getAttribute('href'), `#dependencies?sha=${sha}&q=psr`);
});

/** One npm lockfile with a name at two versions and a name and version installed at two paths, each reached its own way. */
const twins: DependencyInput = { path: 'package-lock.json', ecosystem: 'npm', facts: ['edges', 'license'], packages: [
  item('cliui', { id: 'node_modules/cliui', version: '8.0.1', line: 10 }),
  item('yargs', { id: 'node_modules/yargs', version: '18.0.0', line: 20 }),
  item('string-width', { id: 'node_modules/cliui/node_modules/string-width', version: '7.2.0', line: 30 }),
  item('string-width', { id: 'node_modules/yargs/node_modules/string-width', version: '7.2.0', line: 40 }),
  item('yargs-parser', { id: 'node_modules/yargs-parser', version: '21.1.1', line: 50 }),
  item('yargs-parser', { id: 'node_modules/yargs/node_modules/yargs-parser', version: '22.0.0', line: 60 }),
], lockfile: { ecosystem: 'npm', roots: ['root'], edges: [{ from: 'root', to: 'node_modules/cliui' }, { from: 'root', to: 'node_modules/yargs' },
  { from: 'node_modules/cliui', to: 'node_modules/cliui/node_modules/string-width' },
  { from: 'node_modules/yargs', to: 'node_modules/yargs/node_modules/string-width' },
  { from: 'node_modules/cliui', to: 'node_modules/yargs-parser' }, { from: 'node_modules/yargs', to: 'node_modules/yargs/node_modules/yargs-parser' }] } };

test('each row of a repeated name opens its own panel, and its URL opens it again after a reload', () => {
  const shown = (route: DependencyRoute) => {
    const aside = render({ inputs: [twins] }, route).querySelector('aside')!;
    return [facts(aside).Version![0], text(aside.querySelector('.fx-aside-path')), [...aside.querySelectorAll('.deps-chain li')].map(text).join(' > ')];
  };
  const hrefs = [...render({ inputs: [twins] }).querySelectorAll('tbody tr th a')].map(link => link.getAttribute('href')!)
    .filter(link => /string-width|yargs-parser/.test(link));
  assert.deepEqual(hrefs, [`#dependencies?sha=${sha}&line=30&package=string-width@7.2.0`, `#dependencies?sha=${sha}&line=40&package=string-width@7.2.0`,
    `#dependencies?sha=${sha}&package=yargs-parser@21.1.1`, `#dependencies?sha=${sha}&package=yargs-parser@22.0.0`]);
  const opened = hrefs.map(link => {
    const route = readRoute(link, new Set([sha]), sha);
    const view = render({ inputs: [twins] }, route);
    // The chosen row is the one highlighted, and the address keeps naming it as the search changes.
    assert.equal(view.querySelector('tbody tr[data-selected] th a')!.getAttribute('href'), link);
    type(view.querySelector<HTMLInputElement>('input[type="search"]')!, '');
    assert.equal(location.hash, link);
    return shown(route);
  });
  assert.deepEqual(opened, [
    ['7.2.0', 'package-lock.json, line 30', 'Project > cliui > string-width'], ['7.2.0', 'package-lock.json, line 40', 'Project > yargs > string-width'],
    ['21.1.1', 'package-lock.json, line 50', 'Project > cliui > yargs-parser'], ['22.0.0', 'package-lock.json, line 60', 'Project > yargs > yargs-parser'],
  ]);
  // A link from before names the package alone and opens its first row, as it always did.
  assert.deepEqual(shown({ package: 'yargs-parser' }), ['21.1.1', 'package-lock.json, line 50', 'Project > cliui > yargs-parser']);
});

test('the package panel says a direct requirement, an advisory with its fix, and what the lockfile does not record', () => {
  const direct = render(both, { package: 'symfony/console' });
  assert.equal(text(direct.querySelector('aside .deps-chain')), '');
  assert.equal(text(direct.querySelector('aside .fx-aside-section p')), 'Required by the project itself.');
  assert.deepEqual(facts(direct.querySelector('aside')!).Direct, ['Yes']);

  const indirect = render(both, { package: 'psr/log', lockfile: 'composer.lock' });
  assert.deepEqual([...indirect.querySelectorAll('aside h3')].map(text), []);
  assert.deepEqual(facts(indirect.querySelector('aside')!).Groups, ['packages-dev']);

  const esbuild = render(both, { package: 'esbuild' });
  const aside = esbuild.querySelector('aside')!;
  const all = facts(aside);
  assert.deepEqual(all.Direct, ['Not recorded']);
  assert.deepEqual(all.Source, ['Registry']);
  assert.deepEqual(all.Checksum, ['Recorded']);
  assert.deepEqual(all['Install scripts'], ['Yes']);
  assert.deepEqual(all.Groups, ['dev']);
  assert.deepEqual([...aside.querySelectorAll('h3')].map(text), ['Advisories']);
  const advisory = aside.querySelector('.deps-advisories li')!;
  const anchor = advisory.querySelector<HTMLAnchorElement>('.deps-advisory-link')!;
  assert.equal(text(anchor), 'CVE-2026-1');
  assert.equal(anchor.getAttribute('href'), 'https://www.cve.org/CVERecord?id=CVE-2026-1');
  assert.equal(anchor.target, '_blank');
  assert.equal(text(advisory.querySelector('.fx-state')), 'High');
  assert.equal(text(advisory.querySelector('.deps-advisory-summary')), 'Dev server reads any file');
  assert.equal(text(advisory.querySelector('.deps-advisory-fixed')), 'Fixed in 0.25.0');

  const fsevents = facts(render(both, { package: 'fsevents' }).querySelector('aside')!);
  assert.deepEqual(fsevents.Version, ['Not recorded']);
  assert.deepEqual(fsevents.License, ['Not declared', 'Unknown']);
  assert.deepEqual(fsevents.Checksum, ['None']);
  assert.deepEqual(fsevents['Install scripts'], ['No']);

  const leftPad = facts(render(both, { package: 'left-pad' }).querySelector('aside')!);
  assert.deepEqual(leftPad.Deprecated, ['Yes', 'Use String.prototype.padStart']);
  assert.deepEqual(leftPad.Groups, ['None']);
});

test('a license read from the Go module cache says so, and a format without license records reads Not recorded', () => {
  const go: DependencyInput = { path: 'go.sum', ecosystem: 'Go', facts: [], packages: [
    item('golang.org/x/text', { version: 'v0.21.0', license: 'BSD-3-Clause', licenseSource: 'go-module-cache' }),
    item('example.com/mod', { license: undefined, licenseKind: 'unknown' }),
  ] };
  const cached = facts(render({ inputs: [go] }, { package: 'golang.org/x/text' }).querySelector('aside')!);
  assert.deepEqual(cached.License, ['BSD-3-Clause', 'OSI-approved', 'Identified from the license text in the local Go module cache']);
  const unknown = facts(render({ inputs: [go] }, { package: 'example.com/mod' }).querySelector('aside')!);
  assert.deepEqual(unknown.License, ['Not recorded', 'Unknown']);
});

test('long lists page by fifty, and a chosen package opens on the page that holds it', () => {
  const many: DependencyInput = { path: 'package-lock.json', facts: ['license'],
    packages: Array.from({ length: 120 }, (_, index) => item(`pkg-${String(index).padStart(3, '0')}`, { line: index + 1 })) };
  const view = render({ inputs: [many] });
  assert.equal(result(view), '1–50 of 120 packages');
  const pages = view.querySelector<HTMLElement>('nav[aria-label="Package pages"]')!;
  assert.equal(pages.hidden, false);
  assert.equal(text(pages.querySelector('.fx-note')), '1 of 3');
  clickButton(pages, 'Next');
  assert.equal(result(view), '51–100 of 120 packages');
  assert.equal(names(view)[0], 'pkg-050');
  clickButton(pages, 'Next');
  assert.equal(result(view), '101–120 of 120 packages');
  assert.equal(pages.querySelector<HTMLButtonElement>('button:last-child')!.disabled, true);
  clickButton(pages, 'Previous');
  assert.equal(names(view)[0], 'pkg-050');
  // A narrower search goes back to the first page.
  type(view.querySelector<HTMLInputElement>('input[type="search"]')!, 'pkg-1');
  assert.equal(result(view), '20 packages of 120');
  assert.equal(pages.hidden, true);

  const chosen = render({ inputs: [many] }, { package: 'pkg-110' });
  assert.equal(result(chosen), '101–120 of 120 packages');
  assert.ok(rowOf(chosen, 'pkg-110').hasAttribute('data-selected'));
});

test('with advisories checked the page offers the Advisories view, and a package\'s findings lead to its advisories there', () => {
  const view = render(both, {}, checked);
  const switcher = view.querySelector('[aria-label="View"]')!;
  assert.deepEqual([...switcher.querySelectorAll('button')].map(button => [text(button), button.getAttribute('aria-pressed')]),
    [['Packages', 'true'], ['Advisories', 'false']]);
  const cell = rowOf(view, 'esbuild').querySelector<HTMLAnchorElement>('a.deps-finding-cell')!;
  assert.equal(cell.getAttribute('href'), `#dependencies?sha=${sha}&view=advisories&q=esbuild`);
  assert.equal(cell.title, '1 advisory');
  // A package with legal findings only is no link.
  assert.equal(rowOf(view, 'symfony/string').querySelector('a.deps-finding-cell'), null);
  clickButton(switcher, 'Advisories');
  assert.equal(location.hash, `#dependencies?sha=${sha}&view=advisories`);
});

test('the advisories route opens the Advisories view only where the page offers it', () => {
  const offered = render(both, { view: 'advisories' }, checked);
  assert.ok(offered.querySelector('table.deps-advisory-table'));
  const notChecked = render(both, { view: 'advisories' });
  assert.equal(notChecked.querySelector('table.deps-advisory-table'), null);
  assert.equal(names(notChecked).length, 9);
});

test('the same inspection drawn again lists the same packages', () => {
  resetDom();
  const once = details();
  const first = dependenciesView(once, both, {}, links);
  const second = dependenciesView(once, both, {}, links);
  assert.deepEqual(names(second), names(first));
  const other = dependenciesView(once, { inputs: [composer] }, {}, links);
  assert.equal(names(other).length, 4);
});
