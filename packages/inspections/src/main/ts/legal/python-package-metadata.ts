import { dirname, join } from 'node:path';
import { spdxFromKnownName, catalog } from '@repometry/core/internal/inspection-plugin.js';
import { packageLicenseText, packageRelativePath, packageText } from './package-store-fs.js';
import type { PackageLicenseEvidence } from './package-store-evidence.js';

export const normalizeName = (name: string) => name.toLowerCase().replace(/[-_.]+/g, '-');
export const normalizeVersion = (version: string) => version.toLowerCase().replace(/_/g, '-');

function metadataHeaders(text: string): Map<string, string[]> {
  const fields = new Map<string, string[]>();
  let previous: string[] | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (line === '') break;
    if (/^[ \t]/.test(line) && previous?.length) {
      previous[previous.length - 1] += ' ' + line.trim();
      continue;
    }
    const header = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (header === null) break;
    const name = header[1]!.toLowerCase();
    const field = fields.get(name) ?? [];
    field.push(header[2]!.trim());
    fields.set(name, field);
    previous = field;
  }
  return fields;
}

function single(headers: Map<string, string[]>, field: string): string | undefined {
  const values = headers.get(field);
  return values?.length === 1 ? values[0] || undefined : undefined;
}

export async function metadataLicense(path: string, name: string, version: string): Promise<PackageLicenseEvidence | undefined> {
  const text = await packageText(path);
  if (text === undefined) return undefined;
  const fields = metadataHeaders(text);
  if (normalizeName(single(fields, 'name') ?? '') !== normalizeName(name)
    || normalizeVersion(single(fields, 'version') ?? '') !== normalizeVersion(version)) return undefined;
  const legacy = single(fields, 'license');
  const declared = single(fields, 'license-expression')
    ?? (legacy === undefined ? undefined : catalog.get(legacy.toLowerCase())?.id ?? spdxFromKnownName(legacy));
  if (declared !== undefined) return { licenseSource: 'package-store-declaration', license: declared };

  const files = fields.get('license-file');
  if (files?.length) {
    const license = await metadataLicenseFiles(dirname(path), files);
    if (license !== undefined) return { licenseSource: 'package-store-fingerprint', license };
  }
  const entries = (fields.get('classifier') ?? []).filter(value => value.startsWith('License :: '));
  const licenses = new Set(entries.map(value => spdxFromKnownName(value)));
  if (licenses.size === 1 && !licenses.has(undefined)) {
    return { licenseSource: 'package-store-declaration', license: [...licenses][0]! };
  }
  return files?.length ? { licenseSource: 'package-store-fingerprint' } : undefined;
}

async function metadataLicenseFiles(root: string, files: readonly string[]): Promise<string | undefined> {
  if (files.length > 16) return undefined;
  const licenses = new Set<string>();
  for (const file of files) {
    const path = packageRelativePath(join(root, 'licenses'), file);
    const legacy = packageRelativePath(root, file);
    if (path === undefined || legacy === undefined) return undefined;
    const license = await packageLicenseText(path) ?? await packageLicenseText(legacy);
    if (license === undefined) return undefined;
    licenses.add(license);
  }
  return [...licenses].sort().join(' AND ') || undefined;
}
