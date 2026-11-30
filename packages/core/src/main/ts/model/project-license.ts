import { posix } from 'node:path';
import { isRecord } from '../engine/plugin.js';
import { tomlLicense } from './toml-license.js';
import { vendorDirectory } from './foreign-code.js';
import type { DataContract } from '../engine/plugin.js';
import { declaredLicense } from './license-evidence.js';
import { sourceFiles } from './snapshot.js';
import { isClaimedText } from './source.js';
import type { SourceFile } from './source.js';

const licenseName = /^(?:licen[cs]es?|copying|unlicense)(?:[-_.][a-z0-9][a-z0-9._-]*)?$/i;
const nonProjectLicense = /^(?:notice|licen[cs]e[-_. ](?:header|(?:3rd|third)[-_. ]party))/i;
const reuseLicense = /(?:^|\/)LICENSES\/[A-Za-z0-9][A-Za-z0-9.+-]*\.(?:txt|text|md|markdown|rst)$/;
const adjacentLicense = /[._-](?:licen[cs]e|copying)(?:\.(?:txt|text|md|markdown|rst))?$/i;
const proprietary = /^(?:UNLICENSED|proprietary)$/i;
const gemspecName = /\.gemspec$/;
const decoder = new TextDecoder('utf-8', { fatal: true });
const literal = '"([^"\\\\]*)"|\'([^\'\\\\]*)\'';

export const licenseFileReference = /^SEE LICENSE IN (.+)$/i;

export function referencedLicense(path: string, declaration: string): string | undefined {
  const reference = licenseFileReference.exec(declaration)?.[1];
  if (!reference || posix.isAbsolute(reference) || /[\\:\0]/.test(reference)) return undefined;
  const target = posix.join(posix.dirname(path), reference);
  return target === '.' || target === '..' || target.startsWith('../') ? undefined : target;
}

export function referenceFromManifest(file: SourceFile): string | undefined {
  const name = basename(file.path);
  if (name !== 'package.json' && name !== 'composer.json') return undefined;
  const declaration = projectLicenseDeclaration(file);
  return declaration === undefined ? undefined : referencedLicense(file.path, declaration);
}

export const projectLicenseResultId = 'repometry.project-license-result/v1';
export const checkedProjectLicense = 'repometry.legal.project-license-checked/v1';
export const projectLicenseFiles: DataContract<readonly SourceFile[]> = {
  id: 'repometry.project-license-files/v1',
  accepts(value): value is readonly SourceFile[] {
    if (!sourceFiles.accepts(value)) return false;
    const references = new Set(value.map(referenceFromManifest));
    return value.every(file => (isProjectLicensePath(file.path) || references.has(file.path)) && isClaimedText(file.bytes));
  },
};

export function isLicenseDocument(path: string): boolean {
  const name = basename(path);
  return !nonProjectLicense.test(name) && (licenseName.test(name) || isReuseLicenseDocument(path));
}

export function isReuseLicenseDocument(path: string): boolean {
  return reuseLicense.test(path);
}

/** Conventional project licenses and notices named for a neighboring artifact. */
export function isLicenseEvidenceDocument(path: string): boolean {
  const name = basename(path);
  return !nonProjectLicense.test(name) && (isLicenseDocument(path) || adjacentLicense.test(name));
}

export function isProjectLicensePath(path: string): boolean {
  if (vendorDirectory(path) !== undefined) return false;
  const name = basename(path);
  return isLicenseEvidenceDocument(path) || gemspecName.test(name)
    || ['package.json', 'composer.json', 'Cargo.toml', 'pyproject.toml'].includes(name);
}

export function isProjectLicenseInput(file: SourceFile): boolean {
  return isProjectLicensePath(file.path) && isClaimedText(file.bytes);
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function projectLicenseDeclaration({ path, bytes }: SourceFile): string | undefined {
  if (!isProjectLicensePath(path) || isLicenseEvidenceDocument(path)) return undefined;
  try {
    const text = decoder.decode(bytes);
    const name = basename(path);
    const declaration = name === 'package.json' || name === 'composer.json' ? jsonLicense(text)
      : name === 'Cargo.toml' ? tomlLicense(text, ['package', 'workspace.package'])
      : name === 'pyproject.toml' ? tomlLicense(text, ['project', 'tool.poetry']) : gemspecLicense(text);
    return declaration === undefined || proprietary.test(declaration) ? undefined : declaration;
  } catch {
    return undefined;
  }
}

export function publicNpmRootWithoutLicense({ path, bytes }: SourceFile): boolean {
  if (path !== 'package.json') return false;
  try {
    const manifest: unknown = JSON.parse(decoder.decode(bytes));
    return isRecord(manifest) && typeof manifest.name === 'string' && manifest.name.trim() !== '' && manifest.private !== true
      && manifest.license === undefined && manifest.licenses === undefined;
  } catch {
    return false;
  }
}

function jsonLicense(text: string): string | undefined {
  const manifest: unknown = JSON.parse(text);
  return isRecord(manifest) && manifest.private !== true ? declaredLicense(manifest.license ?? manifest.licenses) : undefined;
}

const gemSingle = new RegExp('^\\s*\\w+\\.license\\s*=\\s*(?:' + literal + ')\\s*(?:#.*)?$', 'm');

function gemspecLicense(text: string): string | undefined {
  const value = gemSingle.exec(text);
  return declaredLicense(value?.[1] ?? value?.[2]);
}
