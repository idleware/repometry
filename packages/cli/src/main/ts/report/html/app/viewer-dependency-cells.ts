// The Dependencies table's columns: what each cell shows, how it sorts, and the tag a lockfile fact leaves on the name.
import type { Finding } from '../../json/wire/domain-types.js';
import { count, element, link } from './viewer-dom.js';
import { columnSpecs, directness, ecosystemOf, findingLevels, findingsSort, recordsFact } from './viewer-dependency-rows.js';
import type { ColumnSpec, DependencyAdvisory, DependencyInput, DependencyPackage, DependencyRow } from './viewer-dependency-rows.js';
import { issueLevels, levelOrder } from './viewer-issue-group.js';

export const kindNames: Readonly<Record<DependencyPackage['licenseKind'], string>> = { osi: 'OSI-approved', other: 'Other license', unknown: 'Unknown' };
export const sourceNames: Readonly<Record<NonNullable<DependencyPackage['source']>, string>> = {
  registry: 'Registry', git: 'Git', url: 'URL', file: 'File', workspace: 'Workspace',
};

/** A value the lockfile does not record, or an absence, in the table's quiet tone. */
export function quiet(text: string): HTMLElement {
  return element('span', 'deps-quiet', text);
}

export const notRecorded = () => quiet('Not recorded');

/** A license as plain text, its kind left to its own column; none is "not declared" only where the format records licenses. */
export function licenseValue(item: DependencyPackage, input: DependencyInput): HTMLElement {
  if (!item.license && !input.facts.includes('license')) return notRecorded();
  return item.license ? element('span', 'deps-license', item.license) : quiet('Not declared');
}

/** A finding's level as the Issues page names it. */
export function levelState(finding: Finding): HTMLElement {
  const state = element('span', 'fx-state', issueLevels[finding.level]);
  state.dataset.state = finding.level;
  state.title = finding.message;
  return state;
}

/** An advisory's level as the Issues page names a finding's, in the same chip. */
export function advisoryState(advisory: Pick<DependencyAdvisory, 'level'>): HTMLElement {
  const state = element('span', 'fx-state', issueLevels[advisory.level]);
  state.dataset.state = advisory.level;
  return state;
}

export function advisoryCount(amount: number): string {
  return `${count(amount)} ${amount === 1 ? 'advisory' : 'advisories'}`;
}

/**
 * The package's findings of both kinds in one cell: the most severe level as the Issues chip and how many there are; the
 * side panel lists them by kind. Empty where it has none. A package with advisories leads to them in the Advisories
 * view, where the page offers it.
 */
export function findingsValue(row: DependencyRow, advisoriesLink?: string): HTMLElement {
  const levels = findingLevels(row);
  const cell = advisoriesLink !== undefined && row.advisories.length ? link(advisoriesLink, '', 'deps-finding-cell')
    : element('span', 'deps-finding-cell');
  if (!levels.length) return cell;
  const parts = [...row.advisories.length ? [advisoryCount(row.advisories.length)] : [],
    ...row.findings.length ? [`${count(row.findings.length)} legal ${row.findings.length === 1 ? 'finding' : 'findings'}`] : []];
  cell.title = parts.join(', ');
  cell.append(advisoryState({ level: levels[0]! }), element('span', 'deps-finding-count', count(levels.length)));
  return cell;
}

/** A package's labels; a package without one leaves the cell empty, "no label" names only the filter's option. */
export function groupsValue(item: DependencyPackage): HTMLElement {
  return element('span', 'deps-groups-cell', item.groups.join(', '));
}

/** Direct, the direct dependency that brings the package in, or why neither is known. */
export function directValue(row: DependencyRow): HTMLElement {
  const known = directness(row);
  if (known.kind === 'direct') return element('span', '', 'Direct');
  if (known.kind === 'indirect') return element('span', '', 'Indirect');
  if (known.kind === 'unrecorded') return notRecorded();
  // The direct dependency's name can be long; the cell keeps its width and the full name stays on hover.
  const via = element('span', 'deps-via', 'via ');
  via.title = `via ${known.through}`;
  via.append(element('code', '', known.through));
  return via;
}

/** A yes-or-no fact of the lockfile, where its format records it. */
function flag(input: DependencyInput, fact: 'installScripts' | 'deprecated', value: unknown): HTMLElement {
  return recordsFact(input, fact) ? element('span', '', value ? 'Yes' : 'No') : notRecorded();
}

export function checksumValue(item: DependencyPackage): HTMLElement {
  return item.hasIntegrity === undefined ? notRecorded() : element('span', '', item.hasIntegrity ? 'Recorded' : 'None');
}

export function sourceValue(item: DependencyPackage): HTMLElement {
  return item.source ? element('span', '', sourceNames[item.source]) : notRecorded();
}

export interface DependencyColumn extends ColumnSpec {
  cell(row: DependencyRow): HTMLElement;
  sort(row: DependencyRow): string | number;
  /** The lockfile fact this column shows, as a tag on the package name while the column is off. */
  tag?(row: DependencyRow): string | undefined;
  readonly numeric?: boolean;
}

type Cells = Omit<DependencyColumn, keyof ColumnSpec>;

const directOrder = { direct: '0', via: '1', indirect: '2', unrecorded: '3' } as const;

const cells: Readonly<Record<ColumnSpec['id'], Cells>> = {
  version: { cell: ({ item }) => item.version ? element('span', 'deps-version', item.version) : notRecorded(), sort: ({ item }) => item.version ?? '' },
  groups: { cell: ({ item }) => groupsValue(item), sort: ({ item }) => item.groups.join(', ') },
  lockfile: { cell: ({ input }) => element('span', 'deps-lockfile', input.path), sort: ({ input }) => input.path },
  ecosystem: { cell: ({ input }) => { const name = ecosystemOf(input); return name ? element('span', '', name) : notRecorded(); },
    sort: ({ input }) => ecosystemOf(input) ?? '' },
  direct: { cell: directValue, sort: row => { const known = directness(row); return directOrder[known.kind] + ('through' in known ? known.through : ''); } },
  license: { cell: ({ item, input }) => licenseValue(item, input), sort: ({ item }) => item.license ?? '' },
  kind: { cell: ({ item }) => element('span', '', kindNames[item.licenseKind]), sort: ({ item }) => kindNames[item.licenseKind] },
  source: { cell: ({ item }) => sourceValue(item), sort: ({ item }) => item.source ? sourceNames[item.source] : '',
    tag: ({ item }) => item.source && item.source !== 'registry' ? sourceNames[item.source] : undefined },
  // A missing checksum is routine in some formats (Composer archives rarely carry one), so it stays in its column and
  // the totals rather than tagging most names.
  checksum: { cell: ({ item }) => checksumValue(item), sort: ({ item }) => String(item.hasIntegrity ?? '') },
  scripts: { cell: ({ item, input }) => flag(input, 'installScripts', item.installScripts), sort: ({ item }) => Number(item.installScripts === true),
    tag: ({ item }) => item.installScripts ? 'Install script' : undefined },
  deprecated: { cell: ({ item, input }) => flag(input, 'deprecated', item.deprecated), sort: ({ item }) => item.deprecated ?? '',
    tag: ({ item }) => item.deprecated === undefined ? undefined : 'Deprecated' },
  line: { cell: ({ item }) => element('span', 'deps-version', count(item.line)), sort: ({ item }) => item.line, numeric: true },
  findings: { cell: findingsValue, sort: findingsSort },
};

/**
 * The columns after the package, each with its cell, its sort and its tag; where the page offers its Advisories view,
 * a package's findings lead to its advisories there.
 */
export function dependencyColumns(inputs: readonly DependencyInput[], advisoriesLink?: (row: DependencyRow) => string): DependencyColumn[] {
  return columnSpecs(inputs).map(spec => ({ ...spec, ...cells[spec.id],
    ...spec.id === 'findings' && advisoriesLink ? { cell: (row: DependencyRow) => findingsValue(row, advisoriesLink(row)) } : {} }));
}
