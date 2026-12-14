import type { DependencyPackage } from './inspection-details-model.js';

export const dependencyIndexSchema = 'urn:repometry:schema:viewer-dependency-index:1';
export const dependencyPartSchema = 'urn:repometry:schema:viewer-dependency-part:1';

/** An edge names its target by package name where one package in the lockfile has that name and an id, else by id. */
export const byName = '=';
export const byId = '#';
export const flags = {
  directRecorded: 1, direct: 2, hasIntegrity: 4, installScripts: 8, deprecated: 16,
  noIntegrity: 32, noInstallScripts: 64, overlongLicense: 128, emptyVersion: 256,
  goModuleLicense: 512, packageDeclaration: 1024, packageFingerprint: 2048, registryLicense: 4096,
} as const;
export const licenseSources = [
  [flags.goModuleLicense, 'go-module-cache'],
  [flags.packageDeclaration, 'package-store-declaration'],
  [flags.packageFingerprint, 'package-store-fingerprint'],
  [flags.registryLicense, 'registry'],
] as const;

export function compare(left: string, right: string): number {
  return Number(left > right) - Number(left < right);
}

function compareOptional(left: string | undefined, right: string | undefined): number {
  return compare(left ?? '', right ?? '');
}

/** The order the decoded inventory lists packages in. */
export function byPackage(left: DependencyPackage, right: DependencyPackage): number {
  return compare(left.name, right.name) || compareOptional(left.version, right.version) || left.line - right.line
    || compareOptional(left.id, right.id);
}
