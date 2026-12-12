import { dependencyInventory } from '@repometry/core/internal/model/dependency-inventory.js';
import type { Dependency, DependencyFact, DependencySource } from '@repometry/core/internal/model/dependency-inventory.js';
import { licenseKind } from '@repometry/core/internal/model/license-expression.js';
import { checkedDependencies, licenseInputEcosystem } from '@repometry/core/internal/model/license-evidence.js';
import type { LicenseKind } from '@repometry/core/internal/model/license-evidence.js';
import type { Report } from '../validation/report.js';
import { dependencyAssetSchema, dependencyFacts } from '../wire/inspection-details-model.js';
import type { DependencyAdvisory, DependencyAsset, DependencyPackage } from '../wire/inspection-details-model.js';
import type { CommitSummary, DependencyCounts } from '../wire/summary-model.js';
import { advisoryLabel, advisoryLevel, dependencyPackageUrl, reportAdvisories } from '@repometry/core/internal/model/dependency-advisory.js';
import type { AdvisoryRecord } from '@repometry/core/internal/model/dependency-advisory.js';

export function dependencyDetails(report: Report, records?: ReadonlyMap<string, AdvisoryRecord>): DependencyAsset | undefined {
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
  const scan = reportAdvisories(report.pluginData?.products);
  const links = new Map(scan?.state === 'checked' ? scan.links.map(({ source, package: id, ids }) => [packageKey(source, id), ids]) : []);
  const advisories: DependencyAdvisory[] = [];
  const positions = new Map<string, number>();
  const inputs = sources.map((source, index) => {
      const { packages, ...input } = source;
      const ecosystem = licenseInputEcosystem(input.path, input.format, input.lockfile);
      const facts = input.facts ?? recordedFacts(input, packages);
      const recordsIntegrity = ecosystem !== 'Composer'
        || packages.some(row => row.hasIntegrity === true || Boolean(row.integrity?.trim()));
      return { ...input, ecosystem,
        facts: recordsIntegrity ? facts : facts.filter(fact => fact !== 'integrity'),
        packages: packages.map(row => {
          const item = present(row, classify(row.license));
          const ids = row.id === undefined ? undefined : links.get(packageKey(index, row.id));
          const related = ids?.flatMap(id => {
            const record = records?.get(id);
            if (!record) return [];
            const purl = dependencyPackageUrl(source, row);
            const affected = record.affected.find(row => row.purl === purl);
            const alias = advisoryLabel(record);
            const score = (affected?.cvss ?? record.cvss)?.score;
            const entry: DependencyAdvisory = { id, ...(alias === id ? {} : { alias }),
              level: affected?.cvss === undefined ? record.level : advisoryLevel(affected.cvss.score),
              ...(score === undefined ? {} : { cvss: Math.round(score * 10) / 10 }),
              fixed: affected?.fixed ?? [], summary: record.summary, url: record.reference };
            const key = JSON.stringify(entry);
            let position = positions.get(key);
            if (position === undefined) {
              position = advisories.length;
              positions.set(key, position);
              advisories.push(entry);
            }
            return [position];
          });
          return related?.length ? { ...item, advisories: related } : item;
        }),
      };
  });
  return { schema: dependencyAssetSchema(inputs), inputs, ...(advisories.length ? { advisories } : {}) };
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
  switch (path.slice(path.lastIndexOf('/') + 1)) {
    case 'package-lock.json':
    case 'npm-shrinkwrap.json': return ['integrity', 'installScripts', 'deprecated', 'license'];
    case 'composer.lock': return ['integrity', 'license'];
    default: return [];
  }
}

function present(row: Dependency, licenseKind: LicenseKind): DependencyPackage {
  const { name, id, version, license, licenseSource, overlongLicense, groups, line, endLine, direct, source,
    integrity, hasIntegrity = integrity?.length ? true : undefined, installScripts, deprecated } = row;
  const sourceKind = source === 'path' ? 'file' : source === 'unknown' ? undefined : source;
  return { name, id, version, license, licenseKind, groups, line, endLine, overlongLicense,
    ...(licenseSource === undefined ? {} : { licenseSource }),
    direct: typeof direct === 'boolean' ? direct : undefined, source: sourceKind, hasIntegrity, installScripts, deprecated };
}

export function dependencyCounts(report: Report): DependencyCounts | undefined {
  const sources = dependencyInventory(report.pluginData?.products);
  if (sources === undefined) return report.dependencyInventoryEmpty ? { total: 0, inputs: 0, withFindings: 0 } : undefined;
  const scan = reportAdvisories(report.pluginData?.products);
  const affected = new Set(scan?.state === 'checked' ? scan.links.map(({ source, package: id }) => packageKey(source, id)) : []);
  const names = legalFindingNames(report.findings);
  const { total, direct, withFindings } = countPackages(sources, names, affected);
  return { total, ...(direct === undefined ? {} : { direct }), inputs: sources.length, withFindings, ...advisoryCounts(scan) };
}

function legalFindingNames(findings: Report['findings']): ReadonlyMap<string, ReadonlySet<string>> {
  const found = new Map<string, Set<string>>();
  for (const finding of findings ?? []) {
    if (finding.category !== 'legal' || finding.path === undefined || finding.anchor === undefined || finding.anchor === '(file)') continue;
    const names = found.get(finding.path);
    if (names) names.add(finding.anchor);
    else found.set(finding.path, new Set([finding.anchor]));
  }
  return found;
}

function countPackages(sources: readonly DependencySource[], found: ReadonlyMap<string, ReadonlySet<string>>,
  affected: ReadonlySet<string>) {
  let total = 0;
  let direct: number | undefined;
  let withFindings = 0;
  for (const [index, { path, packages }] of sources.entries()) {
    total += packages.length;
    const names = found.get(path);
    for (const item of packages) {
      if (typeof item.direct === 'boolean') direct = (direct ?? 0) + Number(item.direct);
      if (names?.has(item.name) || (item.id !== undefined && affected.has(packageKey(index, item.id)))) withFindings++;
    }
  }
  return { total, direct, withFindings };
}

function advisoryCounts(scan: ReturnType<typeof reportAdvisories>) {
  if (scan === undefined) return {};
  return { advisoryStatus: scan.state, advisoryUnchecked: scan.unchecked,
    ...(scan.groups === undefined ? {} : { advisoryGroups: scan.groups }),
    ...(scan.outsideGroups === undefined ? {} : { advisoryOutsideGroups: scan.outsideGroups }),
    ...(scan.state === 'checked' ? { vulnerable: scan.links.length, advisoryCheckedAt: scan.checkedAt }
      : { advisoryReason: scan.reason }) };
}

function packageKey(source: number, id: string): string {
  return source + '\0' + id;
}

/** Older summaries may lack counts or a check reason, or may record zero for unknown directness. */
export function needsDependencyCountRefresh(row: CommitSummary): boolean {
  if (row.dependencies !== undefined) return row.dependencies.direct === 0
    || (row.dependencies.advisoryStatus === 'not-checked' && row.dependencies.advisoryReason === undefined);
  return Boolean(row.quality.legal?.inputs || row.metrics?.some(metric => metric.id === checkedDependencies));
}
