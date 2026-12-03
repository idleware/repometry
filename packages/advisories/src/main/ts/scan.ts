import { advisoryLabel, advisoryLevel, dependencyPackageUrl, osvSource } from '@repometry/core/internal/model/dependency-advisory.js';
import type { AdvisoryLevel, AdvisoryLink, AdvisoryRecord, AdvisoryReference, AdvisoryResult } from '@repometry/core/internal/model/dependency-advisory.js';
import type { Dependency, DependencySource } from '@repometry/core/internal/model/dependency-inventory.js';
import { versionedPackageUrl } from '@repometry/core/internal/model/package-url.js';
import { comparePaths } from '@repometry/core/internal/model/snapshot.js';
import { osvBatchSize, osvRequestTimeout } from './osv.js';
import { AdvisorySession } from './lookup.js';

export const advisoryRule = 'vulnerable-dependency';

interface AdvisoryFinding {
  readonly check: typeof advisoryRule;
  readonly level: AdvisoryLevel;
  readonly path: string;
  readonly anchor: string;
  readonly line: number;
  readonly endLine: number;
  readonly message: string;
}

export interface AdvisoryScan {
  readonly result: AdvisoryResult;
  readonly findings: readonly AdvisoryFinding[];
  readonly records: readonly AdvisoryRecord[];
  readonly failed?: true;
}

interface Target {
  readonly source: number;
  readonly path: string;
  readonly dependency: Dependency & { readonly id: string; readonly version: string };
  readonly packageUrl: string;
  readonly purl: string;
}

function hasPublicOrigin(source: DependencySource, row: Dependency, origins: ReadonlyMap<string, ReadonlySet<string>>): boolean {
  if (source.format || source.lockfile === undefined || row.source !== 'registry' || row.id === undefined) return false;
  // npm's own lockfile reader only calls the default public registry a registry. Yarn, pnpm and Bun readers call any
  // registry a registry, so their packages need the lockfile's proof like every other format.
  if (source.lockfile.ecosystem === 'npm' && /^npm(?:-|$)/.test(source.lockfile.format)) return true;
  // Cargo's reader adds a source qualifier to IDs from every non-default origin.
  if (source.lockfile.ecosystem === 'cargo') return row.id.startsWith('pkg:cargo/') && !row.id.includes('?');
  return origins.get(source.path)?.has(row.id) === true;
}

function targets(sources: readonly DependencySource[], origins: ReadonlyMap<string, ReadonlySet<string>>, include: (path: string) => boolean,
  groups: readonly string[] | undefined) {
  const selected = groups === undefined ? undefined : new Set(groups);
  let outsideGroups = 0;
  const eligible = sources.flatMap((source, index): Target[] => {
    if (!include(source.path)) return [];
    return source.packages.flatMap(row => {
      if (selected !== undefined && row.groups.length > 0 && !row.groups.some(label => selected.has(label))) {
        outsideGroups++;
        return [];
      }
      if (row.id === undefined || row.version === undefined || !hasPublicOrigin(source, row, origins)) return [];
      const base = dependencyPackageUrl(source, row);
      const purl = base === undefined ? undefined : versionedPackageUrl(base, row.version);
      return purl === undefined || base === undefined ? [] : [{ source: index, path: source.path,
        dependency: { ...row, id: row.id, version: row.version }, packageUrl: base, purl }];
    });
  });
  return { eligible, outsideGroups };
}

type Lookup = Pick<AdvisorySession, 'query' | 'record'>;

async function matchedAdvisories(lookup: Lookup, matches: Iterable<readonly AdvisoryReference[]>,
  signal: AbortSignal) {
  const refs = new Map<string, AdvisoryReference>();
  for (const batch of matches) for (const ref of batch) {
    const previous = refs.get(ref.id);
    if (!previous || Date.parse(ref.modified) > Date.parse(previous.modified)) refs.set(ref.id, ref);
  }
  const records = new Map<string, AdvisoryRecord>();
  const queue = [...refs.values()];
  const controller = new AbortController();
  const pending = AbortSignal.any([signal, controller.signal]);
  await Promise.all(Array.from({ length: Math.min(8, queue.length) }, async () => {
    try {
      for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
        pending.throwIfAborted();
        const advisory = await lookup.record(next, pending);
        if (!advisory.withdrawn) records.set(advisory.id, advisory);
      }
    } catch (error) {
      controller.abort(error);
    }
  }));
  pending.throwIfAborted();
  return records;
}

function findingFor(target: Target, advisory: AdvisoryRecord): AdvisoryFinding {
  const { name, version, line, endLine } = target.dependency;
  const affected = advisory.affected.find(({ purl }) => purl === target.packageUrl);
  const fixed = affected?.fixed.join(', ');
  const summary = advisory.summary.replace(/[.!?]$/, '');
  return { check: advisoryRule, level: affected?.cvss === undefined ? advisory.level : advisoryLevel(affected.cvss.score),
    // The advisory is what the issue is about, so an ignore entry can name it: { "anchor": "CVE-2026-1234" }.
    path: target.path, anchor: advisoryLabel(advisory), line, endLine,
    message: `${name} ${version} is affected by ${advisoryLabel(advisory)}: ${summary}.${fixed ? ' Fixed in ' + fixed + '.' : ''}` };
}

export async function scanAdvisories(sources: readonly DependencySource[], origins: ReadonlyMap<string, ReadonlySet<string>>,
  { lookup = new AdvisorySession(), signal, include = () => true, groups }:
  { lookup?: Lookup; signal?: AbortSignal; include?: (path: string) => boolean; groups?: readonly string[] } = {}): Promise<AdvisoryScan> {
  const { eligible, outsideGroups } = targets(sources, origins, include, groups);
  const total = sources.reduce((count, source) => count + source.packages.length, 0);
  const scope = groups === undefined ? {} : { groups, ...(outsideGroups ? { outsideGroups } : {}) };
  if (eligible.length === 0) {
    const reason = outsideGroups > 0 && outsideGroups === total ? 'All dependencies are outside the configured groups'
      : 'No dependencies with a known public registry origin' + (outsideGroups > 0 ? ' within the configured groups' : '');
    return { result: { source: osvSource, state: 'not-checked', unchecked: total, reason, ...scope }, findings: [], records: [] };
  }
  const purls = [...new Set(eligible.map(({ purl }) => purl))];
  const deadline = signal ?? AbortSignal.timeout(osvScanTimeout(purls.length));
  try {
    const matches = await lookup.query(purls, deadline);
    const advisories = await matchedAdvisories(lookup, matches.values(), deadline);
    const links: AdvisoryLink[] = [];
    const findings: AdvisoryFinding[] = [];
    const reported = new Set<string>();
    for (const target of eligible) {
      const ids = (matches.get(target.purl) ?? []).map(({ id }) => id).filter(id => advisories.has(id)).sort();
      if (ids.length === 0) continue;
      links.push({ source: target.source, package: target.dependency.id, ids });
      for (const id of ids) {
        const key = target.purl + '\0' + id;
        if (reported.has(key)) continue;
        reported.add(key);
        findings.push(findingFor(target, advisories.get(id)!));
      }
    }
    return { result: { source: osvSource, state: 'checked', checkedAt: new Date().toISOString(), unchecked: total - eligible.length, links, ...scope }, findings,
      records: [...advisories.values()].sort((a, b) => comparePaths(a.id, b.id)) };
  } catch (error) {
    const reason = deadline.aborted ? 'OSV check timed out' : error instanceof Error && /^OSV |^Could not reach OSV/.test(error.message)
      ? error.message : 'Could not read advisory data';
    return { result: { source: osvSource, state: 'not-checked', unchecked: total, reason, ...scope }, findings: [], records: [], failed: true };
  }
}

/** Allow a request window for each sequential query batch, plus one for advisory details. */
export function osvScanTimeout(packages: number): number {
  return Math.min(60_000, (Math.max(1, Math.ceil(packages / osvBatchSize)) + 1) * osvRequestTimeout);
}
