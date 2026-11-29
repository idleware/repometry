import type { LineChanges } from '@repometry/core/internal/model/changes.js';
import { normalizeFindingIgnore, partitionFindings } from '@repometry/core/internal/model/finding-ignore.js';
import type { Finding } from '@repometry/core/internal/model/finding.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import { dependencySources } from './dependencies.js';
import type { Dependency, DependencySource } from './dependencies.js';

export const changedLicenseCheck = 'license-changed';

export function withLicenseChanges(base: Report, head: Report, changes: LineChanges): Report {
  const before = sourceByPath(base);
  const after = sourceByPath(head);
  const findings = changes.files.flatMap(({ path, previous }) => {
    if (path === null || previous === null) return [];
    const earlier = before.get(previous);
    const later = after.get(path);
    return earlier && later ? changedLicenses(earlier, later) : [];
  });
  if (findings.length === 0) return head;

  const ignore = normalizeFindingIgnore(head.appliedConfig.findingIgnore ?? []);
  const active = partitionFindings(findings, ignore).findings;
  return active.length ? { ...head, findings: [...head.findings ?? [], ...active] } : head;
}

function sourceByPath(report: Report): ReadonlyMap<string, DependencySource> {
  const records = report.pluginData?.products[dependencySources.id] ?? [];
  const result = new Map<string, DependencySource>();
  for (const { value } of records) {
    if (!dependencySources.accepts(value)) continue;
    for (const source of value) {
      if (source.format === undefined && !source.unverified) result.set(source.path, source);
    }
  }
  return result;
}

function changedLicenses(base: DependencySource, head: DependencySource): Finding[] {
  const previous = groupPackages(base.packages, 'name');
  const current = groupPackages(head.packages, 'name');
  const findings: Finding[] = [];
  for (const [name, packages] of current) {
    const earlier = previous.get(name);
    if (!earlier) continue;
    for (const [before, after] of pairPackages(earlier, packages)) {
      if (before.license === undefined || after.license === undefined || normalize(before.license) === normalize(after.license)) continue;
      const label = after.version === undefined ? name : name + '@' + after.version;
      findings.push({ tool: 'licenses', rule: changedLicenseCheck, category: 'legal', level: 'low', path: head.path,
        line: after.line, endLine: after.endLine, anchor: name, groups: after.groups,
        message: `${label} changed its declared license from ${JSON.stringify(before.license)} to ${JSON.stringify(after.license)}.` });
    }
  }
  return findings;
}

function pairPackages(before: readonly Dependency[], after: readonly Dependency[]): readonly (readonly [Dependency, Dependency])[] {
  if (before.length === 1 && after.length === 1) return [[before[0]!, after[0]!]];
  // Several copies of one dependency need an unambiguous match by version.
  const previous = groupPackages(before, 'version');
  const current = groupPackages(after, 'version');
  return [...current].flatMap(([version, packages]) => {
    const earlier = previous.get(version);
    return version !== undefined && earlier?.length === 1 && packages.length === 1 ? [[earlier[0]!, packages[0]!] as const] : [];
  });
}

function groupPackages<Key extends 'name' | 'version'>(packages: readonly Dependency[], key: Key): Map<Dependency[Key], Dependency[]> {
  const result = new Map<Dependency[Key], Dependency[]>();
  for (const dependency of packages) {
    const group = result.get(dependency[key]);
    if (group) group.push(dependency);
    else result.set(dependency[key], [dependency]);
  }
  return result;
}

function normalize(declaration: string): string {
  return declaration.trim().replace(/\s+/g, ' ').toLowerCase();
}
