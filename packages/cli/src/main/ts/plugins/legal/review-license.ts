import type { LineChanges } from '@repometry/core/internal/model/changes.js';
import { normalizeFindingIgnore, partitionFindings } from '@repometry/core/internal/model/finding-ignore.js';
import type { Finding } from '@repometry/core/internal/model/finding.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import { changedDependencyLicenses } from '@repometry/core/internal/usecases/review-dependencies.js';
import { dependencySources } from './dependencies.js';
import type { DependencySource } from './dependencies.js';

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
  return changedDependencyLicenses(base, head).map(({ dependency, before, after }) => {
    const { name, version, line, endLine, groups } = dependency;
    const label = version === undefined ? name : name + '@' + version;
    return { tool: 'licenses', rule: changedLicenseCheck, category: 'legal', level: 'low', path: head.path, line, endLine,
      anchor: name, groups, message: `${label} changed its declared license from ${JSON.stringify(before)} to ${JSON.stringify(after)}.` };
  });
}
