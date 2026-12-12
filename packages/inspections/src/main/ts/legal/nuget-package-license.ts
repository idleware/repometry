import { homedir } from 'node:os';
import { join } from 'node:path';
import { readXml } from '@repometry/core/internal/inspection-plugin.js';
import type { LockPackage } from '@repometry/lockparse';
import { matchesPackageArchive, packageLicenseText, packageRelativePath, packageSegment, packageStoreRoot, packageText } from './package-store-fs.js';
import type { PackageLicenseEvidence } from './package-store-evidence.js';

export async function nugetPackageReader() {
  const home = await packageStoreRoot(process.env.NUGET_PACKAGES || join(homedir(), '.nuget', 'packages'));
  if (home === undefined) return undefined;
  return async (row: LockPackage): Promise<PackageLicenseEvidence | undefined> => {
    if ((row.source !== 'registry' && row.source !== 'unknown') || row.version === undefined || !packageSegment(row.name) || !packageSegment(row.version)) return undefined;
    const name = row.name.toLowerCase();
    const version = nugetVersion(row.version);
    if (version === undefined) return undefined;
    const root = join(home, name, version);
    const text = await packageText(join(root, name + '.nuspec'));
    if (text === undefined) return undefined;
    if (row.integrity !== undefined && !await matchesPackageArchive(join(root, name + '.' + version + '.nupkg'), row.integrity)) return undefined;
    const evidence = nuspecLicense(text, name, version);
    if (evidence?.type === 'expression') return { licenseSource: 'package-store-declaration', license: evidence.value };
    if (evidence?.type !== 'file') return undefined;
    const path = packageRelativePath(root, evidence.value);
    const license = path === undefined ? undefined : await packageLicenseText(path);
    return { licenseSource: 'package-store-fingerprint', ...(license === undefined ? {} : { license }) };
  };
}

function nugetVersion(version: string): string | undefined {
  const match = /^(\d+(?:\.\d+){0,3})(-[\da-z.-]+)?(?:\+[\da-z.-]+)?$/i.exec(version);
  if (match === null) return undefined;
  const [, base, suffix = ''] = match;
  const parts = base!.split('.');
  if (parts.length === 4 && /^0+$/.test(parts[3]!)) parts.pop();
  while (parts.length < 3) parts.push('0');
  return parts.map(part => part.replace(/^0+(?=\d)/, '')).join('.') + suffix.toLowerCase();
}

function nuspecLicense(text: string, name: string, version: string): { type: string; value: string } | undefined {
  const fields = new Map<string, string>();
  let type = '';
  try {
    readXml(text, 'package', () => { throw new Error('Invalid nuspec'); }, {
      open(field, attributes, parents) {
        if (parents.length !== 2 || parents[1] !== 'metadata' || !['id', 'version', 'license'].includes(field)) return;
        if (fields.has(field)) throw new Error('Duplicate nuspec metadata');
        fields.set(field, '');
        if (field === 'license') type = attributes.get('type') ?? '';
      },
      close() {},
      text(value, parents) {
        const field = parents[2];
        if (parents.length === 3 && parents[1] === 'metadata' && field !== undefined && fields.has(field)) {
          fields.set(field, fields.get(field)! + value);
        }
      },
    });
  } catch {
    return undefined;
  }
  if (fields.get('id')?.trim().toLowerCase() !== name || nugetVersion(fields.get('version')?.trim() ?? '') !== version) return undefined;
  const value = fields.get('license')?.trim();
  return value ? { type, value } : undefined;
}
