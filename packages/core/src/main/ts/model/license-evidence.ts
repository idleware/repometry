import { isRecord } from './plugin-data.js';
import type { DataContract } from '../engine/plugin.js';
import { sourceFiles } from './snapshot.js';
import type { SourceFile } from './source.js';

export const maxLicenseLength = 256;
export const maxLicenseFileBytes = 64 * 1024 * 1024;
export const licenseDependencyInventory = 'repometry.license-dependencies/v2';
export type LicenseKind = 'osi' | 'other' | 'unknown';
export type LicenseKindCounts = Readonly<Record<LicenseKind, number>>;
export interface LicenseGroupCount { readonly name: string; readonly count: number }
export interface LicenseInputSummary {
  readonly path: string;
  readonly checked: number;
  readonly ecosystem?: string;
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
  const ecosystem = isRecord(source.lockfile) && typeof source.lockfile.ecosystem === 'string' ? source.lockfile.ecosystem : undefined;
  return { path: source.path, checked, groups, licenseKinds: kinds, ...(ecosystem ? { ecosystem } : {}) };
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

const legacyLockfileKinds = {
  'package-lock.json': 'npm', 'npm-shrinkwrap.json': 'npm', 'composer.lock': 'composer',
  'Cargo.lock': 'native', 'go.sum': 'unverified', 'Gemfile.lock': 'native', 'poetry.lock': 'native',
  'Pipfile.lock': 'native', 'pnpm-lock.yaml': 'unverified', 'yarn.lock': 'unverified', 'uv.lock': 'native',
} as const;
const lockfileKinds = Object.freeze({ ...legacyLockfileKinds,
  'go.mod': 'native', 'gradle.lockfile': 'native', 'buildscript-gradle.lockfile': 'native', 'packages.lock.json': 'native', 'Package.resolved': 'native',
  'pubspec.lock': 'native', 'mix.lock': 'native', '.terraform.lock.hcl': 'native', 'renv.lock': 'native',
  'cpanfile.snapshot': 'native', 'pdm.lock': 'native', 'conan.lock': 'native',
} as const);
export const licenseLockNames = Object.keys(lockfileKinds);
export const legacyLicenseLockNames = Object.keys(legacyLockfileKinds);
export function licenseLockKind(name: string): typeof lockfileKinds[keyof typeof lockfileKinds] | undefined {
  return Object.hasOwn(lockfileKinds, name) ? lockfileKinds[name as keyof typeof lockfileKinds] : undefined;
}

export function isLicenseLockfile(path: string): boolean {
  return licenseLockKind(path.slice(path.lastIndexOf('/') + 1)) !== undefined;
}

export const licenseImportFormats = ['cyclonedx', 'spdx'] as const;
export type LicenseImportFormat = typeof licenseImportFormats[number];
export interface LicenseImportFile extends SourceFile {
  readonly format: LicenseImportFormat;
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
  readonly companions?: readonly SourceFile[];
};

export const licenseFiles: DataContract<readonly LicenseEvidenceFile[]> = {
  id: 'repometry.license-files/v1',
  accepts: (value): value is readonly LicenseEvidenceFile[] => sourceFiles.accepts(value)
    && value.every(file => file.bytes.byteLength <= maxLicenseFileBytes
      && (!('format' in file) || licenseImportFormats.some(format => format === file.format))
      && (!('companions' in file) || (sourceFiles.accepts(file.companions)
        && file.companions.every(manifest => manifest.bytes.byteLength <= maxLicenseFileBytes)))),
};

export function declaredLicense(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (isRecord(value) && typeof value.type === 'string') return declaredLicense(value.type);
  if (!Array.isArray(value) || !value.length) return undefined;
  const choices = value.map(entry => typeof entry === 'string' || isRecord(entry) ? declaredLicense(entry) : undefined);
  return choices.every(choice => choice !== undefined) ? choices.map(choice => '(' + choice + ')').join(' OR ') : undefined;
}
