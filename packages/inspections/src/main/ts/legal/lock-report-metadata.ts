import {
  legacyLicenseLockNames, licenseDependencyInventory, dependencyInventory, isRecord,
  type LicenseEvidenceFile, type PluginData, type FileClaims, type Plugin,
} from '@repometry/core/internal/inspection-plugin.js';
import { legacyDependencySourcesSchema } from './dependencies.js';

const legacyNames = new Set(legacyLicenseLockNames);
const legacyGlobs = new Set(legacyLicenseLockNames.map(name => '**/' + name));

export function legacyLockMetadata(data: PluginData | undefined, sources: readonly LicenseEvidenceFile[]): boolean {
  if (sources.some(({ path, format }) => format === undefined && !legacyNames.has(path.slice(path.lastIndexOf('/') + 1)))) return false;
  const products = data?.products[licenseDependencyInventory] ?? [];
  return products.every(({ value }) => Array.isArray(value) && value.every(row => !isRecord(row) || row.lockfile === undefined));
}

export function lockReportClaims({ id, claims }: Plugin, legacy: boolean): FileClaims | undefined {
  return legacy && id === 'licenses' && claims?.globs
    ? { ...claims, globs: claims.globs.filter(glob => legacyGlobs.has(glob)) } : claims;
}

export function lockReportData(data: PluginData | undefined): PluginData | undefined {
  if (data?.contracts?.[licenseDependencyInventory] === undefined) return data;
  const sources = dependencyInventory(data.products);
  if (sources?.some(row => row.facts !== undefined || row.packages.some(packageRow => packageRow.source !== undefined
    || packageRow.integrity !== undefined || packageRow.hasIntegrity !== undefined
    || packageRow.installScripts !== undefined || packageRow.deprecated !== undefined))) return data;
  return { ...data, contracts: { ...data.contracts, [licenseDependencyInventory]: legacyDependencySourcesSchema } };
}
