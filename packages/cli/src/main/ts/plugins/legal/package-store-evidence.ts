import { spdxLicenses } from '@repometry/core/internal/model/license-names.js';
import { conventionalLicense } from './package-store-fs.js';
import { isSpdxLicenseExpression } from './policy.js';

export interface PackageLicenseEvidence {
  readonly licenseSource: 'package-store-declaration' | 'package-store-fingerprint';
  readonly license?: string;
}

/**
 * An unordered package license list carries no choice operator. Require every term under policy. Known license names
 * become SPDX when every term is an SPDX expression or a known name.
 */
export function allDeclaredLicenses(values: readonly string[]): string | undefined {
  const declared = values.map(value => value.trim()).filter(Boolean);
  const licenses = [...new Set(spdxLicenses(declared) ?? declared)].sort();
  if (licenses.length < 2) return licenses[0];
  return licenses.map(license => /\s/.test(license) ? '(' + license + ')' : license).join(' AND ');
}

/** Use bundled text as evidence when the manifest has no usable SPDX declaration. */
export async function localPackageLicense(directory: string, declared: string | undefined): Promise<PackageLicenseEvidence | undefined> {
  if (declared !== undefined && isSpdxLicenseExpression(declared)) {
    return { license: declared, licenseSource: 'package-store-declaration' };
  }
  const license = await conventionalLicense(directory);
  if (license !== undefined) return { license, licenseSource: 'package-store-fingerprint' };
  return declared === undefined ? undefined : { license: declared, licenseSource: 'package-store-declaration' };
}
