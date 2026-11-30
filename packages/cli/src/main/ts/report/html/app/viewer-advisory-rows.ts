// The Dependencies page's Advisories view: one row per known advisory, joined to the packages it affects.
import { advisoryLabel, directness } from './viewer-dependency-rows.js';
import type { DependencyAdvisory, DependencyCounts, DependencyInventory, DependencyRow } from './viewer-dependency-rows.js';
import { collator, contains } from './viewer-dom.js';
import { levelOrder } from './viewer-issue-group.js';

export interface AdvisoryRow {
  readonly advisory: DependencyAdvisory;
  /** Its alias, as a CVE, where it has one, else its own id. */
  readonly label: string;
  /** The packages it affects, by name, then by lockfile. */
  readonly packages: readonly DependencyRow[];
}

/**
 * Whether the page offers its Advisories view: only where the advisories were checked at the commit and some package
 * links to a known one. Otherwise the switch is not drawn at all, since the view would have nothing to show.
 */
export function offersAdvisories(counts: DependencyCounts | undefined, inventory: DependencyInventory): boolean {
  const known = inventory.advisories ?? [];
  return counts?.advisoryStatus === 'checked'
    && inventory.inputs.some(input => input.packages.some(item => item.advisories?.some(index => known[index] !== undefined)));
}

/** The level first (critical first), then the higher CVSS score, then the label. */
export function advisoryOrder(a: AdvisoryRow, b: AdvisoryRow): number {
  return levelOrder[a.advisory.level] - levelOrder[b.advisory.level] || (b.advisory.cvss ?? -1) - (a.advisory.cvss ?? -1)
    || collator.compare(a.label, b.label);
}

/** Every advisory a package links to, once, with the packages it affects, in the default order. */
export function advisoryRows(inventory: DependencyInventory, rows: readonly DependencyRow[]): AdvisoryRow[] {
  const known = inventory.advisories ?? [];
  const affected = new Map<number, DependencyRow[]>();
  for (const row of rows) {
    for (const index of new Set(row.item.advisories ?? [])) {
      if (known[index] !== undefined) affected.set(index, [...affected.get(index) ?? [], row]);
    }
  }
  return [...affected].map(([index, packages]) => ({ advisory: known[index]!, label: advisoryLabel(known[index]!), packages }))
    .sort(advisoryOrder);
}

/**
 * How the project reaches a package: "Direct", or "via" the packages above it from the direct dependency down. Nothing
 * where the lockfile records no links, or no path to the package.
 */
export function chainText(row: DependencyRow): string | undefined {
  if (!row.input.facts.includes('edges')) return undefined;
  const known = directness(row);
  if (known.kind === 'direct') return 'Direct';
  return known.kind === 'via' && row.chain ? `via ${row.chain.slice(0, -1).join(' → ')}` : undefined;
}

/** A package as the Advisories view names it: name@version, or the name alone where no version is recorded. */
export function packageVersion(row: DependencyRow): string {
  return row.item.version ? `${row.item.name}@${row.item.version}` : row.item.name;
}

/** The rows whose label, id, affected package name or summary holds the query, ignoring case. */
export function filterAdvisories(list: readonly AdvisoryRow[], query: string): AdvisoryRow[] {
  const text = query.trim().toLowerCase();
  return list.filter(({ advisory, label, packages }) =>
    contains(text, [label, advisory.id, advisory.alias, advisory.summary, ...packages.map(row => row.item.name)]));
}

export type AdvisoryColumnId = 'advisory' | 'level' | 'cvss' | 'package' | 'fixed' | 'chain' | 'summary';

export interface AdvisoryColumnSpec {
  readonly id: AdvisoryColumnId;
  readonly label: string;
  /** The way its first click sorts. */
  readonly ascending: boolean;
  readonly numeric?: boolean;
}

/**
 * The view's columns. The advisory and its level come first, so they never scroll out of view; CVSS only where some
 * advisory has a score, the chain only where some affected package's lockfile records links.
 */
export function advisoryColumns(list: readonly AdvisoryRow[]): AdvisoryColumnSpec[] {
  const columns: (AdvisoryColumnSpec & { readonly shown?: boolean })[] = [
    { id: 'advisory', label: 'Advisory', ascending: true },
    { id: 'level', label: 'Level', ascending: true },
    { id: 'cvss', label: 'CVSS', ascending: false, numeric: true, shown: list.some(row => row.advisory.cvss !== undefined) },
    { id: 'package', label: 'Package', ascending: true },
    { id: 'fixed', label: 'Fixed in', ascending: true },
    { id: 'chain', label: 'Chain', ascending: true, shown: list.some(row => row.packages.some(item => item.input.facts.includes('edges'))) },
    { id: 'summary', label: 'Summary', ascending: true },
  ];
  return columns.filter(column => column.shown !== false).map(({ shown, ...column }) => column);
}

const sortKeys: Readonly<Record<AdvisoryColumnId, (row: AdvisoryRow) => string | number>> = {
  advisory: row => row.label,
  level: row => levelOrder[row.advisory.level],
  cvss: row => row.advisory.cvss ?? -1,
  package: row => row.packages.map(packageVersion).join(' '),
  fixed: row => row.advisory.fixed.join(', '),
  chain: row => row.packages.map(item => chainText(item) ?? '').join(' '),
  summary: row => row.advisory.summary,
};

/** The rows by a column, either way; rows that tie keep the default order. */
export function sortAdvisories(list: readonly AdvisoryRow[], column: AdvisoryColumnId, ascending: boolean): AdvisoryRow[] {
  const key = sortKeys[column];
  const direction = ascending ? 1 : -1;
  return [...list].sort((a, b) => {
    const left = key(a);
    const right = key(b);
    const order = typeof left === 'number' && typeof right === 'number' ? left - right : collator.compare(String(left), String(right));
    return order * direction || advisoryOrder(a, b);
  });
}

export interface AdvisoryTotals {
  readonly advisories: number;
  /** Advisories by level, most severe first; only the levels present. */
  readonly levels: readonly (readonly [level: DependencyAdvisory['level'], count: number])[];
  /** Packages with at least one of these advisories, each counted once. */
  readonly packages: number;
}

export function advisoryTotals(list: readonly AdvisoryRow[]): AdvisoryTotals {
  const levels = (['critical', 'high', 'medium', 'low', 'unknown'] as const)
    .map(level => [level, list.filter(row => row.advisory.level === level).length] as const).filter(([, amount]) => amount > 0);
  return { advisories: list.length, levels, packages: new Set(list.flatMap(row => row.packages)).size };
}
