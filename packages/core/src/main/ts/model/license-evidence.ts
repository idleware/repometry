import { isRecord } from './plugin-data.js';
import type { DataContract } from '../engine/plugin.js';
import { sourceFiles } from './snapshot.js';
import type { SourceFile } from './source.js';
import type { DependencySource } from './dependency-inventory.js';

export const maxLicenseLength = 256;
export const maxLicenseFileBytes = 64 * 1024 * 1024;
export const licenseDependencyInventory = 'repometry.license-dependencies/v2';
export type LicenseKind = 'osi' | 'other' | 'unknown';
export type LicenseKindCounts = Readonly<Record<LicenseKind, number>>;
export interface LicenseGroupCount { readonly name: string; readonly count: number }
export interface LicenseInputSummary {
  readonly path: string;
  readonly checked: number;
  readonly unlabelled: number;
  readonly ecosystem: string;
  readonly groups: readonly LicenseGroupCount[];
  readonly licenseKinds: LicenseKindCounts;
}

export function licenseInputSummaries(products: unknown): readonly LicenseInputSummary[] | undefined {
  if (!isRecord(products)) return undefined;
  const entries = products[licenseDependencyInventory];
  if (!Array.isArray(entries) || !isRecord(entries[0]) || !Array.isArray(entries[0].value)) return undefined;
  const summaries = (entries[0].value as unknown[]).map(licenseInputSummary);
  return summaries.every(summary => summary !== undefined) ? summaries : undefined;
}

export function licenseInputSummary(source: unknown): LicenseInputSummary | undefined {
  if (!isRecord(source) || typeof source.path !== 'string' || !Array.isArray(source.packages)) return undefined;
  const checked = source.packages.length;
  const kinds = licenseKindCounts(source.licenseKinds, checked);
  const groups = licenseGroupCounts(source.groups, checked);
  if (kinds === undefined || groups === undefined) return undefined;
  const unlabelled = source.packages.filter(pkg => isRecord(pkg) && Array.isArray(pkg.groups) && pkg.groups.length === 0).length;
  return { path: source.path, checked, unlabelled, ecosystem: licenseInputEcosystem(source.path, source.format, source.lockfile), groups, licenseKinds: kinds };
}

function licenseKindCounts(value: unknown, checked: number): LicenseKindCounts | undefined {
  if (!isRecord(value)) return undefined;
  const { osi, other, unknown } = value;
  return validCount(osi) && validCount(other) && validCount(unknown) && osi + other + unknown === checked
    ? { osi, other, unknown } : undefined;
}

function licenseGroupCounts(value: unknown, checked: number): readonly LicenseGroupCount[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const counts: LicenseGroupCount[] = [];
  for (const item of value as unknown[]) {
    if (!isRecord(item) || typeof item.name !== 'string' || !validCount(item.count) || item.count > checked) return undefined;
    counts.push({ name: item.name, count: item.count });
  }
  return counts;
}

function validCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export const checkedDependencies = 'repometry.legal.checked-dependencies/v1';

const legacyLockfiles = {
  'package-lock.json': ['npm', 'npm'], 'npm-shrinkwrap.json': ['npm', 'npm'], 'composer.lock': ['composer', 'composer'],
  'Cargo.lock': ['native', 'cargo'], 'go.sum': ['unverified', 'go'], 'Gemfile.lock': ['native', 'rubygems'], 'poetry.lock': ['native', 'pypi'],
  'Pipfile.lock': ['native', 'pypi'], 'pnpm-lock.yaml': ['unverified', 'npm'], 'yarn.lock': ['unverified', 'npm'], 'uv.lock': ['native', 'pypi'],
} as const;
const lockfiles = Object.freeze({ ...legacyLockfiles,
  // JavaScript lockfiles are read by @repometry/lockparse.
  'package-lock.json': ['native', 'npm'], 'npm-shrinkwrap.json': ['native', 'npm'],
  'yarn.lock': ['native', 'npm'], 'pnpm-lock.yaml': ['native', 'npm'], 'bun.lock': ['native', 'npm'], 'deno.lock': ['native', 'deno'],
  'go.mod': ['native', 'go'], 'gradle.lockfile': ['native', 'maven'], 'buildscript-gradle.lockfile': ['native', 'maven'],
  'packages.lock.json': ['native', 'nuget'], 'Package.resolved': ['native', 'swift'], 'pubspec.lock': ['native', 'pub'],
  'mix.lock': ['native', 'hex'], '.terraform.lock.hcl': ['native', 'terraform'], 'renv.lock': ['native', 'cran'],
  'cpanfile.snapshot': ['native', 'cpan'], 'pdm.lock': ['native', 'pypi'], 'conan.lock': ['native', 'conan'],
} as const);
const ecosystemLabels: Readonly<Record<string, string>> = {
  npm: 'npm', composer: 'Composer', cargo: 'Cargo', go: 'Go', rubygems: 'RubyGems', pypi: 'PyPI', maven: 'Maven',
  nuget: 'NuGet', swift: 'Swift', pub: 'Pub', hex: 'Hex', terraform: 'Terraform', cran: 'CRAN', cpan: 'CPAN', conan: 'Conan',
  deno: 'Deno',
};

export const licenseLockNames = Object.keys(lockfiles);
export const legacyLicenseLockNames = Object.keys(legacyLockfiles);

function lockfileKind(name: string): typeof lockfiles[keyof typeof lockfiles] | undefined {
  return Object.hasOwn(lockfiles, name) ? lockfiles[name as keyof typeof lockfiles] : undefined;
}

export function licenseLockKind(name: string): typeof lockfiles[keyof typeof lockfiles][0] | undefined {
  return lockfileKind(name)?.[0];
}

export function licenseInputEcosystem(path: string, format: unknown, graph: unknown): string {
  const recorded = isRecord(graph) && typeof graph.ecosystem === 'string' ? graph.ecosystem.trim() : '';
  const ecosystem = recorded || (format === undefined ? lockfileKind(path.slice(path.lastIndexOf('/') + 1))?.[1] : undefined);
  if (ecosystem === undefined) return 'Unknown';
  return Object.hasOwn(ecosystemLabels, ecosystem) ? ecosystemLabels[ecosystem]! : ecosystem;
}

export function isLicenseLockfile(path: string): boolean {
  return licenseLockKind(path.slice(path.lastIndexOf('/') + 1)) !== undefined;
}

export const licenseImportFormats = ['cyclonedx', 'spdx'] as const;
export type LicenseImportFormat = typeof licenseImportFormats[number];
export interface LicenseImportFile extends SourceFile {
  readonly format: LicenseImportFormat;
  readonly normalized?: DependencySource;
}
export interface LicenseInput {
  readonly format: LicenseImportFormat;
  readonly file: string;
}
export interface ImportedLicenseEvidence {
  readonly formats: readonly LicenseImportFormat[];
  readonly files: readonly LicenseImportFile[];
  readonly skipped: readonly { readonly path: string; readonly message: string }[];
}
export type LicenseEvidenceFile = SourceFile & {
  readonly format?: LicenseImportFormat;
  readonly normalized?: DependencySource;
  readonly companions?: readonly SourceFile[];
  readonly unavailableCompanions?: readonly string[];
  /** Host context for offline lookups. It is never persisted. */
  readonly repositoryRoot?: string;
};

export const licenseFiles: DataContract<readonly LicenseEvidenceFile[]> = {
  id: 'repometry.license-files/v1',
  accepts: (value): value is readonly LicenseEvidenceFile[] => sourceFiles.accepts(value) && value.every(isBoundedLicenseFile),
};

function isBoundedLicenseFile(file: SourceFile): boolean {
  if (!(file.bytes.byteLength <= maxLicenseFileBytes)) return false;
  if ('repositoryRoot' in file && typeof file.repositoryRoot !== 'string') return false;
  if ('format' in file && !licenseImportFormats.some(format => format === file.format)) return false;
  if ('companions' in file) {
    if (!sourceFiles.accepts(file.companions)) return false;
    if (!file.companions.every(manifest => manifest.bytes.byteLength <= maxLicenseFileBytes)) return false;
  }
  return !('unavailableCompanions' in file) || (Array.isArray(file.unavailableCompanions)
    && file.unavailableCompanions.every(path => typeof path === 'string'));
}

export function declaredLicense(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (isRecord(value) && typeof value.type === 'string') return declaredLicense(value.type);
  if (!Array.isArray(value) || !value.length) return undefined;
  const choices = value.map(entry => typeof entry === 'string' || isRecord(entry) ? declaredLicense(entry) : undefined);
  return choices.every(choice => choice !== undefined) ? choices.map(choice => '(' + choice + ')').join(' OR ') : undefined;
}
