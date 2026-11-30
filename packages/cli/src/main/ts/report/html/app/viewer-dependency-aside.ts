// The Dependencies page's side panel: totals over the packages in view, or the details of the package chosen.
import { checksumValue, groupsValue, kindNames, levelState, licenseValue, notRecorded, quiet, sourceValue } from './viewer-dependency-cells.js';
import { count, element, externalLink, link, parentPath } from './viewer-dom.js';
import { dependencyTotals, directness, recordsDirect, recordsFact } from './viewer-dependency-rows.js';
import type { DependencyInput, DependencyRow, LockFact } from './viewer-dependency-rows.js';
import type { Route } from './viewer-route.js';
import { spokenList } from './viewer-table-cells.js';

/** A link elsewhere in the report at the page's commit. */
export type Links = (route: Omit<Route, 'sha'>) => string;

/** One row of the panel's facts; a value may be an element, as a quiet "Not recorded" is. */
function fact(label: string, value: string | HTMLElement, context?: string): HTMLElement {
  const pair = element('div');
  const shown = element('dd');
  shown.append(value);
  pair.append(element('dt', '', label), shown);
  if (context) pair.append(element('dd', 'fx-note', context));
  return pair;
}

function facts(...rows: HTMLElement[]): HTMLElement {
  const list = element('dl', 'fx-kv');
  list.append(...rows);
  return list;
}

function section(title: string, ...content: HTMLElement[]): HTMLElement {
  const result = element('section', 'fx-aside-section');
  result.append(element('h3', '', title), ...content);
  return result;
}

function panel(label: string, title: string, className = 'fx-aside'): { aside: HTMLElement; heading: HTMLElement } {
  const aside = element('aside', className);
  aside.setAttribute('aria-label', label);
  const heading = element('div', 'fx-aside-heading');
  heading.append(element('h2', '', title));
  aside.append(heading);
  return { aside, heading };
}

/** Where only some lockfiles record a fact, the total says which. */
function recordedIn(inputs: readonly DependencyInput[], records: (input: DependencyInput) => boolean): string | undefined {
  const paths = inputs.filter(records).map(input => input.path);
  return paths.length && paths.length < inputs.length ? `Recorded in ${spokenList(paths)} only.` : undefined;
}

/** The totals of the packages in view, with the lockfile facts the inputs record. */
export function totalsPanel(rows: readonly DependencyRow[], inputs: readonly DependencyInput[], links: Links): HTMLElement {
  const { aside } = panel('Dependency totals', inputs.length === 1 ? inputs[0]!.path : 'All lockfiles');
  const totals = dependencyTotals(rows, inputs);
  aside.append(facts(
    fact('Packages', count(totals.packages)),
    fact('Direct', totals.direct === undefined ? notRecorded() : count(totals.direct), recordedIn(inputs, recordsDirect)),
    fact('Lockfiles', count(inputs.length)),
    fact('With findings', count(totals.withFindings)),
  ));
  const legal = element('p', 'fx-aside-links');
  legal.append(link(links({ page: 'overview', area: 'legal' }), 'License details in Legal', 'fx-inline-link'));
  aside.append(section('Licenses', facts(fact('OSI-approved', count(totals.kinds.osi)), fact('Other licenses', count(totals.kinds.other)),
    fact('Unknown', count(totals.kinds.unknown))), legal));
  // A fact no lockfile here records has no total to show.
  const lockFacts = ([['installScripts', 'Install scripts', totals.installScripts], ['deprecated', 'Deprecated', totals.deprecated],
    ['hasIntegrity', 'Without checksum', totals.withoutChecksum], ['source', 'Not from a registry', totals.notFromRegistry]] as const)
    .filter(([name]) => inputs.some(input => recordsFact(input, name as LockFact)))
    .map(([name, label, total]) => fact(label, count(total), recordedIn(inputs, input => recordsFact(input, name))));
  if (lockFacts.length) aside.append(section('Recorded in lockfiles', facts(...lockFacts)));
  return aside;
}

/**
 * The chain from the project down to the package. Without dependency links in this inspection there is no section:
 * the viewer cannot tell a lockfile that lacks them from an inspection made before they were read, so it blames neither.
 */
function chainSection(row: DependencyRow): HTMLElement[] {
  if (!row.input.facts.includes('edges')) return [];
  const known = directness(row);
  if (known.kind === 'direct') return [section('Chain', element('p', 'fx-note', 'Required by the project itself.'))];
  if (known.kind !== 'via') return [];
  const chain = element('ol', 'deps-chain');
  chain.append(element('li', '', 'Project'), ...row.chain!.map(name => element('li', '', name)));
  return [section('Chain', chain)];
}

function findingsSection(row: DependencyRow, links: Links): HTMLElement[] {
  if (!row.findings.length) return [];
  const list = element('ul', 'deps-findings');
  list.append(...row.findings.map(finding => {
    const item = element('li');
    item.append(levelState(finding), link(links({ page: 'issues', category: 'legal', query: row.item.name }), finding.message));
    return item;
  }));
  return [section('Findings', list)];
}

/** A package's facts, each one its lockfile does not record reading so; then its chain, its findings and its line. */
export function packagePanel(row: DependencyRow, links: Links, close: string): HTMLElement {
  const { item, input } = row;
  const { aside, heading } = panel('Package details', item.name, 'fx-aside fx-file');
  const closer = link(close, '', 'fx-close');
  closer.setAttribute('aria-label', 'Close package details');
  closer.title = 'Close package details';
  heading.append(closer, element('p', 'fx-aside-path', `${input.path}, line ${count(item.line)}`));
  const known = directness(row).kind;
  const flag = (name: LockFact, value: unknown) => recordsFact(input, name) ? (value ? 'Yes' : 'No') : notRecorded();
  aside.append(facts(
    fact('Version', item.version ? element('span', 'deps-version', item.version) : notRecorded()),
    fact('Groups', item.groups.length ? groupsValue(item) : quiet('None')),
    fact('Direct', known === 'unrecorded' ? notRecorded() : known === 'direct' ? 'Yes' : 'No'),
    fact('License', licenseValue(item, input), kindNames[item.licenseKind]),
    fact('Source', sourceValue(item)),
    fact('Checksum', checksumValue(item)),
    fact('Install scripts', flag('installScripts', item.installScripts)),
    ...item.deprecated === undefined ? [] : [fact('Deprecated', 'Yes', item.deprecated)],
  ), ...chainSection(row), ...findingsSection(row, links));
  const source = element('p', 'fx-aside-links');
  source.append(link(links({ page: 'metrics', file: input.path, directory: parentPath(input.path), line: item.line }),
    `Open ${input.path} at line ${count(item.line)}`, 'fx-inline-link'));
  aside.append(source);
  return aside;
}

/** The page at a commit with no lockfile or SBOM: what is missing, and where the supported inputs are listed. */
export function emptyDependencies(): HTMLElement {
  const empty = element('p', 'deps-empty', 'No dependency inventory for this commit: it has no lockfile and imports no SBOM. ');
  empty.append(externalLink('https://github.com/idleware/repometry/blob/master/docs/cli.md#license-checks', 'Supported lockfiles'));
  return empty;
}
