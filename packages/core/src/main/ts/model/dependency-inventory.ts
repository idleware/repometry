import { licenseDependencyInventory, licenseImportFormats, licenseInputSummary } from './license-evidence.js';
import type { LicenseGroupCount, LicenseImportFormat, LicenseKindCounts } from './license-evidence.js';
import { isRecord } from './plugin-data.js';
import type { DataContract } from '../engine/plugin.js';

export const dependencyFacts = ['direct', 'integrity', 'installScripts', 'deprecated', 'edges', 'license'] as const;
export type DependencyFact = typeof dependencyFacts[number];
export const licenseSources = ['go-module-cache', 'package-store-declaration', 'package-store-fingerprint', 'registry'] as const;

type DependencySourceKind = 'registry' | 'git' | 'path' | 'url' | 'workspace' | 'unknown';
interface DependencyGraph {
  readonly format: string;
  readonly ecosystem: string;
  readonly roots: readonly string[];
  readonly edges: readonly { readonly from: string; readonly to: string }[];
  readonly losses: readonly string[];
}

export const registryOrigins = ['.yarnrc.yml', 'yarn default'] as const;

export interface Dependency {
  readonly name: string;
  readonly id?: string;
  readonly direct?: boolean | 'unknown';
  readonly source?: DependencySourceKind;
  readonly registryOrigin?: typeof registryOrigins[number];
  readonly integrity?: string;
  readonly hasIntegrity?: boolean;
  readonly installScripts?: boolean;
  readonly deprecated?: string;
  readonly version?: string;
  readonly license?: string;
  readonly licenseSource?: typeof licenseSources[number];
  readonly overlongLicense?: true;
  readonly groups: readonly string[];
  readonly line: number;
  readonly endLine: number;
}

export interface RawDependencySource {
  readonly path: string;
  readonly packages: readonly Dependency[];
  readonly unverified?: true;
  readonly format?: LicenseImportFormat;
  readonly facts?: readonly DependencyFact[];
  readonly lockfile?: DependencyGraph;
}

export interface DependencySource extends RawDependencySource {
  readonly groups: readonly LicenseGroupCount[];
  readonly licenseKinds: LicenseKindCounts;
}

export const dependencySources: DataContract<readonly DependencySource[]> = {
  id: licenseDependencyInventory,
  accepts: (value): value is readonly DependencySource[] => Array.isArray(value) && value.every(isDependencySource),
};

function isDependencySource(value: unknown): value is DependencySource {
  if (!isRecord(value) || !Array.isArray(value.packages) || !licenseInputSummary(value)) return false;
  const format = value.format === undefined || licenseImportFormats.some(format => format === value.format);
  const facts = value.facts === undefined || Array.isArray(value.facts) && new Set(value.facts).size === value.facts.length
    && value.facts.every(fact => dependencyFacts.some(known => fact === known));
  if (!format || !facts || (value.unverified !== undefined && value.unverified !== true)) return false;
  if (value.lockfile !== undefined && !isLockDescription(value.lockfile, value.packages)) return false;
  return value.packages.every(isDependency);
}

function isDependency(value: unknown): value is Dependency {
  if (!isRecord(value) || typeof value.name !== 'string' || !value.name) return false;
  const groups = Array.isArray(value.groups) && value.groups.every(group => typeof group === 'string' && group.length > 0);
  const declaration = optionalText(value.version) && optionalText(value.license) && (value.overlongLicense === undefined || value.overlongLicense === true);
  if (!groups || !declaration || !validRange(value.line, value.endLine)) return false;
  const provenance = (value.licenseSource === undefined || licenseSources.some(source => source === value.licenseSource))
    && (value.registryOrigin === undefined || registryOrigins.some(origin => origin === value.registryOrigin));
  if (!provenance || !optionalText(value.id) || !optionalText(value.integrity) || !optionalText(value.deprecated)) return false;
  return optionalBoolean(value.installScripts) && optionalBoolean(value.hasIntegrity)
    && optionalChoice(value.direct, directFlags) && optionalChoice(value.source, sourceKinds);
}

function optionalText(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

function optionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === 'boolean';
}

function optionalChoice(value: unknown, choices: readonly unknown[]): boolean {
  return value === undefined || choices.includes(value);
}

function validRange(line: unknown, endLine: unknown): boolean {
  return isLine(line) && isLine(endLine) && endLine >= line;
}

function isLine(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

export const directFlags: readonly unknown[] = [true, false, 'unknown'];
export const sourceKinds: readonly unknown[] = ['registry', 'git', 'path', 'url', 'unknown', 'workspace'];
function isLockDescription(value: unknown, packages: readonly unknown[]): boolean {
  if (!isRecord(value) || typeof value.format !== 'string' || !value.format || typeof value.ecosystem !== 'string' || !value.ecosystem) return false;
  if (!Array.isArray(value.roots) || !Array.isArray(value.edges) || !Array.isArray(value.losses)) return false;
  if (!value.roots.every(root => typeof root === 'string' && root !== '') || !value.losses.every(loss => typeof loss === 'string' && loss !== '')) return false;
  const ids = new Set<unknown>(value.roots);
  for (const row of packages) {
    if (!isRecord(row) || typeof row.id !== 'string' || row.id === '' || ids.has(row.id)) return false;
    ids.add(row.id);
  }
  return value.edges.every(edge => isRecord(edge) && typeof edge.from === 'string' && typeof edge.to === 'string'
    && ids.has(edge.from) && ids.has(edge.to));
}

export function dependencyInventory(products: unknown): readonly DependencySource[] | undefined {
  if (!isRecord(products)) return undefined;
  const records = products[licenseDependencyInventory];
  const value = Array.isArray(records) && isRecord(records[0]) ? records[0].value : undefined;
  return dependencySources.accepts(value) ? value : undefined;
}
