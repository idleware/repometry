import { realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { catalog } from '@repometry/core/internal/model/spdx-catalog.js';
import type { LockPackage } from '@repometry/lockparse';
import { packageEntries, packageLicenseText, packageRelativePath, packageSegment, packageStoreRoot, packageText } from './package-store-fs.js';
import type { PackageLicenseEvidence } from './package-store-evidence.js';

const classifiers = new Map([
  ['MIT License', 'MIT'], ['ISC License (ISCL)', 'ISC'], ['Mozilla Public License 2.0 (MPL 2.0)', 'MPL-2.0'],
  ['GNU General Public License v3 (GPLv3)', 'GPL-3.0-only'],
  ['GNU General Public License v3 or later (GPLv3+)', 'GPL-3.0-or-later'],
  ['GNU Affero General Public License v3 or later (AGPLv3+)', 'AGPL-3.0-or-later'],
]);
const normalizeName = (name: string) => name.toLowerCase().replace(/[-_.]+/g, '-');
const normalizeVersion = (version: string) => version.toLowerCase().replace(/_/g, '-');

export async function pythonPackageReader(project: string | undefined) {
  const local = project === undefined ? [] : [join(project, '.venv'), join(project, 'venv')];
  const active = process.env.VIRTUAL_ENV;
  const indexes: ReadonlyMap<string, readonly string[]>[] = [];
  const visited = new Set<string>();
  for (const root of [...local, ...(active ? [active] : [])]) {
    const path = root === active ? await packageStoreRoot(root) : await realpath(root).catch(() => undefined);
    if (path === undefined || root !== active && path !== root || visited.has(path)) continue;
    visited.add(path);
    indexes.push(await pythonMetadataPaths(path));
  }
  return async (row: LockPackage): Promise<PackageLicenseEvidence | undefined> => {
    if (row.version === undefined || row.source !== 'registry' || !packageSegment(row.name) || !packageSegment(row.version)) return undefined;
    const key = normalizeName(row.name) + '@' + normalizeVersion(row.version);
    for (const index of indexes) {
      const paths = index.get(key);
      if (paths === undefined) continue;
      if (paths.length !== 1) return undefined;
      const found = await metadataLicense(paths[0]!, row.name, row.version);
      if (found !== undefined) return found;
    }
    return undefined;
  };
}

async function pythonMetadataPaths(root: string): Promise<ReadonlyMap<string, readonly string[]>> {
  const lib = join(root, 'lib');
  const versions = (await packageEntries(lib, 'directory') ?? []).filter(name => /^python\d+\.\d+$/.test(name));
  const sitePackages = [...versions.map(version => join(lib, version, 'site-packages')), join(root, 'Lib', 'site-packages')];
  const index = new Map<string, string[]>();
  const visited = new Set<string>();
  for (const directory of sitePackages) {
    const path = await realpath(directory).catch(() => undefined);
    if (path === undefined || (path !== directory && path !== join(root, 'lib', 'site-packages')) || visited.has(path)) continue;
    visited.add(path);
    for (const entry of await packageEntries(path, 'directory') ?? []) {
      const parts = /^(.+)-([^-]+)\.dist-info$/.exec(entry);
      if (parts === null) continue;
      const key = normalizeName(parts[1]!) + '@' + normalizeVersion(parts[2]!);
      const metadata = join(path, entry, 'METADATA');
      const paths = index.get(key);
      if (paths === undefined) index.set(key, [metadata]);
      else paths.push(metadata);
    }
  }
  return index;
}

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

async function metadataLicense(path: string, name: string, version: string): Promise<PackageLicenseEvidence | undefined> {
  const text = await packageText(path);
  if (text === undefined) return undefined;
  const fields = metadataHeaders(text);
  if (normalizeName(single(fields, 'name') ?? '') !== normalizeName(name)
    || normalizeVersion(single(fields, 'version') ?? '') !== normalizeVersion(version)) return undefined;
  const legacy = single(fields, 'license');
  const declared = single(fields, 'license-expression') ?? catalog.get(legacy?.toLowerCase() ?? '')?.id;
  if (declared !== undefined) return { licenseSource: 'package-store-declaration', license: declared };

  const files = fields.get('license-file');
  if (files?.length) {
    const license = await metadataLicenseFiles(dirname(path), files);
    if (license !== undefined) return { licenseSource: 'package-store-fingerprint', license };
  }
  const entries = (fields.get('classifier') ?? []).filter(value => value.startsWith('License :: '));
  const licenses = new Set(entries.map(value => classifiers.get(value.split(' :: ').at(-1)!)));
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
