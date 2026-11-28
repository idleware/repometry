import type { DataContract } from '../engine/plugin.js';
import { sourceFiles } from './snapshot.js';
import type { SourceFile } from './source.js';

export const maxLicenseFileBytes = 64 * 1024 * 1024;
export const checkedDependencies = 'repometry.legal.checked-dependencies/v1';

const lockfileKinds = Object.freeze({
  'package-lock.json': 'npm', 'npm-shrinkwrap.json': 'npm', 'composer.lock': 'composer',
  'Cargo.lock': 'unverified', 'go.sum': 'unverified', 'Gemfile.lock': 'unverified', 'poetry.lock': 'unverified',
  'Pipfile.lock': 'unverified', 'pnpm-lock.yaml': 'unverified', 'yarn.lock': 'unverified', 'uv.lock': 'unverified',
} as const);
export const licenseLockNames = Object.keys(lockfileKinds);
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
export type LicenseEvidenceFile = SourceFile & { readonly format?: LicenseImportFormat };

export const licenseFiles: DataContract<readonly LicenseEvidenceFile[]> = {
  id: 'repometry.license-files/v1',
  accepts: (value): value is readonly LicenseEvidenceFile[] => sourceFiles.accepts(value)
    && value.every(file => file.bytes.byteLength <= maxLicenseFileBytes
      && (!('format' in file) || licenseImportFormats.some(format => format === file.format))),
};
