import { dependencyInventory } from '@repometry/core/internal/model/dependency-inventory.js';
import type { Dependency, DependencyFact, DependencySource } from '@repometry/core/internal/model/dependency-inventory.js';
import { licenseKind } from '@repometry/core/internal/model/license-expression.js';
import { checkedDependencies, licenseInputEcosystem, licenseLockKind } from '@repometry/core/internal/model/license-evidence.js';
import type { LicenseKind } from '@repometry/core/internal/model/license-evidence.js';
import type { Report } from '../validation/report.js';
import { dependenciesSchema, dependencyFacts } from '../wire/inspection-details-model.js';
import type { DependencyAsset, DependencyPackage } from '../wire/inspection-details-model.js';
import type { CommitSummary, DependencyCounts } from '../wire/summary-model.js';

export function dependencyDetails(report: Report): DependencyAsset | undefined {
  const sources = dependencyInventory(report.pluginData?.products);
  if (sources === undefined) return undefined;
  const kinds = new Map<string | undefined, LicenseKind>();
  const classify = (expression: string | undefined): LicenseKind => {
    const known = kinds.get(expression);
    if (known !== undefined) return known;
    const kind = licenseKind(expression);
    kinds.set(expression, kind);
    return kind;
  };
  return { schema: dependenciesSchema,
    inputs: sources.map(({ packages, ...input }) => {
      const ecosystem = licenseInputEcosystem(input.path, input.format, input.lockfile);
      const facts = input.facts ?? recordedFacts(input, packages);
      const recordsIntegrity = ecosystem !== 'Composer'
        || packages.some(row => row.hasIntegrity === true || Boolean(row.integrity?.trim()));
      return { ...input, ecosystem,
        facts: recordsIntegrity ? facts : facts.filter(fact => fact !== 'integrity'),
        packages: packages.map(row => present(row, classify(row.license))),
      };
    }) };
}

function recordedFacts({ lockfile, path, format, unverified }: Omit<DependencySource, 'packages'>,
  packages: readonly Dependency[]): readonly DependencyFact[] {
  if (lockfile !== undefined) {
    // Older native inventories have graph losses and observed package evidence, without a capability list.
    const observed = { direct: packages.some(item => typeof item.direct === 'boolean'), edges: lockfile.edges.length > 0,
      integrity: packages.some(item => item.hasIntegrity !== undefined || item.integrity !== undefined),
      license: packages.some(item => item.license !== undefined), installScripts: false, deprecated: false };
    return dependencyFacts.filter(fact => observed[fact] && !lockfile.losses.includes(fact === 'license' ? 'licenses' : fact));
  }
  if (unverified) return [];
  if (format !== undefined) return ['license'];
  switch (licenseLockKind(path.slice(path.lastIndexOf('/') + 1))) {
    case 'npm': return ['integrity', 'installScripts', 'deprecated', 'license'];
    case 'composer': return ['integrity', 'license'];
    default: return [];
  }
}

function present(row: Dependency, licenseKind: LicenseKind): DependencyPackage {
  const { name, id, version, license, overlongLicense, groups, line, endLine, direct, source,
    integrity, hasIntegrity = integrity?.length ? true : undefined, installScripts, deprecated } = row;
  const sourceKind = source === 'path' ? 'file' : source === 'unknown' ? undefined : source;
  return { name, id, version, license, licenseKind, groups, line, endLine, overlongLicense,
    direct: typeof direct === 'boolean' ? direct : undefined, source: sourceKind, hasIntegrity, installScripts, deprecated };
}

export function dependencyCounts(report: Report): DependencyCounts | undefined {
  const sources = dependencyInventory(report.pluginData?.products);
  if (sources === undefined) return undefined;
  const found = new Map<string, Set<string>>();
  for (const finding of report.findings ?? []) {
    if (finding.category !== 'legal' || finding.path === undefined || finding.anchor === undefined || finding.anchor === '(file)') continue;
    const names = found.get(finding.path);
    if (names) names.add(finding.anchor);
    else found.set(finding.path, new Set([finding.anchor]));
  }
  let total = 0;
  let direct: number | undefined;
  let withFindings = 0;
  for (const { path, packages } of sources) {
    total += packages.length;
    const names = found.get(path);
    for (const item of packages) {
      if (typeof item.direct === 'boolean') direct = (direct ?? 0) + Number(item.direct);
      if (names?.has(item.name)) withFindings++;
    }
  }
  return { total, ...(direct === undefined ? {} : { direct }), inputs: sources.length, withFindings };
}

/** Older summaries have no inventory counts or may record zero for unknown directness. */
export function needsDependencyCountRefresh(row: CommitSummary): boolean {
  if (row.dependencies !== undefined) return row.dependencies.direct === 0;
  return Boolean(row.quality.legal?.inputs || row.metrics?.some(metric => metric.id === checkedDependencies));
}
