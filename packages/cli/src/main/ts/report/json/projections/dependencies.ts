import { dependencyInventory } from '@repometry/core/internal/model/dependency-inventory.js';
import type { Dependency } from '@repometry/core/internal/model/dependency-inventory.js';
import { licenseKind } from '@repometry/core/internal/model/license-expression.js';
import type { LicenseKind } from '@repometry/core/internal/model/license-evidence.js';
import type { Report } from '../validation/report.js';
import { dependenciesSchema } from '../wire/inspection-details-model.js';
import type { DependencyAsset, DependencyPackage } from '../wire/inspection-details-model.js';
import type { DependencyCounts } from '../wire/summary-model.js';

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
  return { schema: dependenciesSchema, sha: report.subject.id,
    inputs: sources.map(({ packages, ...input }) => ({ ...input, packages: packages.map(row => present(row, classify(row.license))) })) };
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
  let direct = 0;
  let withFindings = 0;
  for (const { path, packages } of sources) {
    total += packages.length;
    const names = found.get(path);
    for (const item of packages) {
      if (item.direct === true) direct++;
      if (names?.has(item.name)) withFindings++;
    }
  }
  return { total, direct, inputs: sources.length, withFindings };
}
