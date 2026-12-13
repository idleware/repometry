import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { LockPackage } from '@repometry/lockparse';
import { packageEntries, packageSegment, packageStoreRoot } from './package-store-fs.js';
import type { PackageLicenseEvidence } from './package-store-evidence.js';

import { metadataLicense, normalizeName, normalizeVersion } from './python-package-metadata.js';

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
