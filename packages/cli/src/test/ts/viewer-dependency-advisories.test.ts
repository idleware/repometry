import { resetDom } from './helpers/viewer-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InspectionDetails } from '../../main/ts/report/json/wire/inspection-details-model.js';
import { dependenciesView } from '../../main/ts/report/html/app/viewer-dependencies.js';
import type { Links } from '../../main/ts/report/html/app/viewer-dependency-aside.js';
import type { DependencyAdvisory, DependencyCounts, DependencyInventory, DependencyPackage } from '../../main/ts/report/html/app/viewer-dependency-data.js';
import { href } from '../../main/ts/report/html/app/viewer-route.js';

const sha = 'd'.repeat(40);
const links: Links = route => href({ ...route, sha });

const item = (name: string, extra: Partial<DependencyPackage> = {}): DependencyPackage =>
  ({ name, licenseKind: 'osi', license: 'MIT', groups: [], line: 1, endLine: 1, ...extra });

const advisory = (id: string, level: DependencyAdvisory['level'], extra: Partial<DependencyAdvisory> = {}): DependencyAdvisory =>
  ({ id, level, fixed: [], summary: `${id} summary`, url: `https://osv.dev/vulnerability/${id}`, ...extra });

/** GHSA-A hits glob in both lockfiles; the graph runs project → c8 → test-exclude → minimatch, and project → glob. */
const inventory: DependencyInventory = {
  advisories: [
    advisory('GHSA-A', 'high', { alias: 'CVE-2026-1', cvss: 7.5, summary: 'Command injection in glob', fixed: ['10.5.0', '11.1.0'] }),
    advisory('GHSA-B', 'medium', { summary: 'ReDoS in minimatch' }),
    advisory('GHSA-C', 'critical', { alias: 'CVE-2026-3', cvss: 9.8, summary: 'Prototype pollution' }),
  ],
  inputs: [
    { path: 'package-lock.json', facts: ['direct', 'edges', 'license'], lockfile: { roots: ['root'], edges: [
      { from: 'root', to: 'c8' }, { from: 'c8', to: 'te' }, { from: 'te', to: 'mm' }, { from: 'root', to: 'glob' }] },
    packages: [
      item('c8', { id: 'c8', direct: true, version: '10.1.3' }),
      item('test-exclude', { id: 'te', direct: false, version: '7.0.1' }),
      item('minimatch', { id: 'mm', direct: false, version: '9.0.5', advisories: [1] }),
      item('glob', { id: 'glob', direct: true, version: '10.4.5', advisories: [0] }),
    ] },
    { path: 'site/package-lock.json', facts: ['license'], packages: [
      item('glob', { version: '7.2.3', advisories: [0] }),
      item('minimist', { advisories: [2] }),
    ] },
  ],
};

const checked: DependencyCounts = { total: 6, inputs: 2, withFindings: 4, advisoryStatus: 'checked' };

function render(list: DependencyInventory = inventory, query?: string): HTMLElement {
  resetDom(`http://localhost/#dependencies?sha=${sha}&view=advisories`);
  const view = dependenciesView({ findings: [] } as Partial<InspectionDetails> as InspectionDetails, list,
    { view: 'advisories', query }, links, checked);
  document.body.append(view);
  return view;
}

const text = (node: Element | null | undefined) => node?.textContent ?? '';
const labels = (view: HTMLElement) => [...view.querySelectorAll('tbody tr th')].map(text);
const headers = (view: HTMLElement) => [...view.querySelectorAll('thead th')].map(text);
const result = (view: HTMLElement) => text(view.querySelector('.fx-results'));
const header = (view: HTMLElement, label: string) => [...view.querySelectorAll('thead th')].find(th => text(th) === label)!;
const rowOf = (view: HTMLElement, label: string) => [...view.querySelectorAll('tbody tr')].find(row => text(row.querySelector('th')) === label)!;

function type(view: HTMLElement, value: string): void {
  const input = view.querySelector<HTMLInputElement>('input[type="search"]')!;
  input.value = value;
  input.dispatchEvent(new Event('input'));
}

test('the Advisories view lists each advisory once, the most severe first, with its level, score, packages, fix, chain and summary', () => {
  const view = render();
  assert.deepEqual(headers(view), ['Advisory', 'Level', 'CVSS', 'Package', 'Fixed in', 'Chain', 'Summary']);
  assert.deepEqual(labels(view), ['CVE-2026-3', 'CVE-2026-1', 'GHSA-B']);
  assert.equal(header(view, 'Level').getAttribute('aria-sort'), 'ascending');
  assert.equal(result(view), '3 advisories');

  const glob = rowOf(view, 'CVE-2026-1');
  const anchor = glob.querySelector<HTMLAnchorElement>('th a.deps-advisory-link')!;
  assert.equal(anchor.getAttribute('href'), 'https://osv.dev/vulnerability/GHSA-A');
  assert.equal(anchor.target, '_blank');
  const cells = [...glob.querySelectorAll('td')];
  assert.equal(text(cells[0]), 'High');
  assert.equal(cells[0]!.querySelector<HTMLElement>('.fx-state')!.dataset.state, 'high');
  assert.equal(text(cells[1]), '7.5');
  // The package and its chain take one line per affected package, so they line up across the row.
  const packages = [...cells[2]!.querySelectorAll<HTMLAnchorElement>('a.deps-advisory-package')];
  assert.deepEqual(packages.map(text), ['glob@10.4.5', 'glob@7.2.3']);
  assert.deepEqual(packages.map(node => node.title), ['glob@10.4.5', 'glob@7.2.3']);
  // The name is in both lockfiles, so each link names its own.
  assert.deepEqual(packages.map(node => node.getAttribute('href')), [`#dependencies?sha=${sha}&package=glob&lockfile=package-lock.json`,
    `#dependencies?sha=${sha}&package=glob&lockfile=site%2Fpackage-lock.json`]);
  assert.equal(text(cells[3]), '10.5.0, 11.1.0');
  const chain = [...cells[4]!.querySelectorAll<HTMLElement>('.deps-advisory-chain')];
  // An unknown chain keeps its line with a no-break space.
  assert.deepEqual(chain.map(text), ['Direct', '\u00a0']);
  assert.deepEqual(chain.map(node => node.title), ['Direct', '']);
  assert.ok(chain.every(node => node.classList.contains('deps-advisory-line')));
  assert.equal(text(cells[5]), 'Command injection in glob');

  const minimatch = [...rowOf(view, 'GHSA-B').querySelectorAll('td')];
  assert.equal(text(minimatch[1]), '');
  assert.equal(text(minimatch[4]), 'via c8 → test-exclude');
  const minimist = rowOf(view, 'CVE-2026-3').querySelector<HTMLAnchorElement>('a.deps-advisory-package')!;
  assert.equal(text(minimist), 'minimist');
  assert.equal(minimist.getAttribute('href'), `#dependencies?sha=${sha}&package=minimist`);
});

test('the totals count the advisories in view, the packages they affect and each level', () => {
  const view = render();
  const aside = view.querySelector('aside[aria-label="Advisory totals"]')!;
  assert.equal(text(aside.querySelector('h2')), 'All lockfiles');
  const pairs = [...aside.querySelectorAll('dl > div')].map(pair => [text(pair.querySelector('dt')), text(pair.querySelector('dd'))]);
  assert.deepEqual(pairs, [['Advisories', '3'], ['Affected packages', '4'], ['Critical', '1'], ['High', '1'], ['Medium', '1']]);
  assert.equal(text(aside.querySelector('h3')), 'Levels');
  assert.equal(text(aside.querySelector('.deps-advisory-note')), 'Advisories checked.');
});

test('the search narrows the advisories by package or summary, and the URL follows it', () => {
  const view = render();
  type(view, 'minim');
  assert.deepEqual(labels(view), ['CVE-2026-3', 'GHSA-B']);
  assert.equal(result(view), '2 of 3 advisories');
  assert.equal(location.hash, `#dependencies?sha=${sha}&view=advisories&q=minim`);
  const aside = view.querySelector('aside')!;
  assert.deepEqual([...aside.querySelectorAll('dl > div dt')].map(text), ['Advisories', 'Affected packages', 'Critical', 'Medium']);

  type(view, 'nothing like it');
  assert.deepEqual(labels(view), []);
  assert.equal(result(view), 'No advisories match this filter.');
  assert.equal(view.querySelector<HTMLElement>('[role="region"][aria-label="Advisories"]')!.hidden, true);
  // No advisory in view leaves no levels to list.
  assert.equal(view.querySelector('aside h3'), null);

  const linked = render(inventory, 'pollution');
  assert.equal(linked.querySelector<HTMLInputElement>('input[type="search"]')!.value, 'pollution');
  assert.deepEqual(labels(linked), ['CVE-2026-3']);
});

test('the view switch shows Advisories pressed and goes back to the package list', () => {
  const view = render();
  const switcher = view.querySelector('[aria-label="View"]')!;
  assert.equal(text(switcher.querySelector('[aria-pressed="true"]')), 'Advisories');
  [...switcher.querySelectorAll('button')].find(button => text(button) === 'Packages')!.click();
  assert.equal(location.hash, `#dependencies?sha=${sha}`);
});

test('a single advisory is counted in the singular, without the CVSS and Chain columns nothing could fill', () => {
  const one: DependencyInventory = { advisories: [advisory('GHSA-Z', 'low')],
    inputs: [{ path: 'yarn.lock', facts: [], packages: [item('lodash', { version: '4.17.20', advisories: [0] })] }] };
  const view = render(one);
  assert.deepEqual(headers(view), ['Advisory', 'Level', 'Package', 'Fixed in', 'Summary']);
  assert.equal(result(view), '1 advisory');
  assert.equal(text(view.querySelector('aside h2')), 'yarn.lock');
  assert.deepEqual([...view.querySelectorAll('tbody td')].map(text), ['Low', 'lodash@4.17.20', '', 'GHSA-Z summary']);
});

test('a header sorts the advisories, and the choice holds on the next visit while its column is there', () => {
  const view = render();
  header(view, 'CVSS').querySelector('button')!.click();
  // A score sorts highest first on its first click.
  assert.equal(header(view, 'CVSS').getAttribute('aria-sort'), 'descending');
  assert.equal(header(view, 'Level').hasAttribute('aria-sort'), false);
  assert.deepEqual(labels(view), ['CVE-2026-3', 'CVE-2026-1', 'GHSA-B']);
  header(view, 'CVSS').querySelector('button')!.click();
  assert.equal(header(view, 'CVSS').getAttribute('aria-sort'), 'ascending');
  assert.deepEqual(labels(view), ['GHSA-B', 'CVE-2026-1', 'CVE-2026-3']);

  const again = render();
  assert.equal(header(again, 'CVSS').getAttribute('aria-sort'), 'ascending');
  assert.deepEqual(labels(again), ['GHSA-B', 'CVE-2026-1', 'CVE-2026-3']);

  // Without scores there is no CVSS column, and the table sorts by level.
  const unscored: DependencyInventory = { ...inventory, advisories: inventory.advisories!.map(({ cvss, ...rest }) => rest) };
  const fallback = render(unscored);
  assert.equal(header(fallback, 'Level').getAttribute('aria-sort'), 'ascending');
  assert.deepEqual(labels(fallback), ['CVE-2026-3', 'CVE-2026-1', 'GHSA-B']);

  header(fallback, 'Summary').querySelector('button')!.click();
  assert.deepEqual(labels(fallback), ['CVE-2026-1', 'CVE-2026-3', 'GHSA-B']);
  header(fallback, 'Package').querySelector('button')!.click();
  assert.deepEqual(labels(fallback), ['CVE-2026-1', 'GHSA-B', 'CVE-2026-3']);
  header(fallback, 'Level').querySelector('button')!.click();
  assert.equal(header(fallback, 'Level').getAttribute('aria-sort'), 'ascending');
});

test('more than fifty advisories page by fifty, and a search starts again on the first page', () => {
  const many: DependencyInventory = {
    advisories: Array.from({ length: 60 }, (_, index) => advisory(`GHSA-${String(index).padStart(3, '0')}`, 'medium')),
    inputs: [{ path: 'package-lock.json', facts: [], packages: Array.from({ length: 60 },
      (_, index) => item(`pkg-${index}`, { advisories: [index] })) }],
  };
  const view = render(many);
  assert.equal(result(view), '1–50 of 60 advisories');
  const pages = view.querySelector<HTMLElement>('nav[aria-label="Advisory pages"]')!;
  assert.equal(pages.hidden, false);
  const button = (label: string) => [...pages.querySelectorAll('button')].find(node => text(node) === label)!;
  assert.equal(button('Previous').disabled, true);
  button('Next').click();
  assert.equal(result(view), '51–60 of 60 advisories');
  assert.equal(labels(view)[0], 'GHSA-050');
  assert.equal(button('Next').disabled, true);
  button('Previous').click();
  assert.equal(labels(view)[0], 'GHSA-000');
  button('Next').click();
  type(view, 'GHSA-05');
  assert.equal(result(view), '10 of 60 advisories');
  assert.equal(pages.hidden, true);
});
