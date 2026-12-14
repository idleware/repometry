import { homedir } from 'node:os';
import { join } from 'node:path';
import { spdxFromPomLicense, readXml } from '@repometry/core/internal/inspection-plugin.js';
import type { LockPackage } from '@repometry/lockparse';
import { packageEntries, packageSegment, packageStoreRoot, packageText } from './package-store-fs.js';
import type { PackageLicenseEvidence } from './package-store-evidence.js';

export async function mavenPackageReader() {
  const [maven, gradle] = await Promise.all([
    packageStoreRoot(join(homedir(), '.m2', 'repository')),
    packageStoreRoot(join(process.env.GRADLE_USER_HOME || join(homedir(), '.gradle'), 'caches', 'modules-2', 'files-2.1')),
  ]);
  if (maven === undefined && gradle === undefined) return undefined;
  return async (row: LockPackage): Promise<PackageLicenseEvidence | undefined> => {
    const { name, version } = row;
    const group = mavenGroup(row.id);
    if (version === undefined || group === undefined || !packageSegment(name) || !packageSegment(version)) return undefined;
    const filename = name + '-' + version + '.pom';
    const paths: string[] = [];
    if (gradle !== undefined) {
      const root = join(gradle, group, name, version);
      for (const hash of await packageEntries(root, 'directory') ?? []) paths.push(join(root, hash, filename));
    }
    if (maven !== undefined) paths.push(join(maven, ...group.split('.'), name, version, filename));
    let license: string | undefined;
    for (const path of paths) {
      const text = await packageText(path);
      const declared = text === undefined ? undefined : pomLicense(text, group, name, version);
      if (declared === undefined) continue;
      if (license !== undefined && license !== declared) return undefined;
      license = declared;
    }
    return license === undefined ? undefined : { licenseSource: 'package-store-declaration', license };
  };
}

function mavenGroup(id: string): string | undefined {
  const segment = /^pkg:maven\/([^/]+)\//.exec(id)?.[1];
  if (segment === undefined) return undefined;
  const group = decodeURIComponent(segment);
  return group.split('.').every(packageSegment) ? group : undefined;
}

function pomLicense(text: string, group: string, name: string, version: string): string | undefined {
  const coordinates = new Map<string, string>();
  const licenses: { name: string; url: string }[] = [];
  try {
    readXml(text, 'project', () => { throw new Error('Invalid POM'); }, {
      open(field, _, parents) {
        if (field === 'license' && parents.length === 2 && parents[1] === 'licenses') licenses.push({ name: '', url: '' });
      },
      close() {},
      text(value, parents) {
        const field = parents.at(-1);
        if (parents.length === 4 && parents[1] === 'licenses' && parents[2] === 'license' && (field === 'name' || field === 'url')) {
          licenses.at(-1)![field] += value;
        } else if (isCoordinateContext(parents)
          && (field === 'groupId' || field === 'artifactId' || field === 'version')) {
          const key = parents.length === 2 ? field : 'parent:' + field;
          coordinates.set(key, (coordinates.get(key) ?? '') + value);
        }
      },
    });
  } catch {
    return undefined;
  }
  if ((coordinates.get('groupId') ?? coordinates.get('parent:groupId'))?.trim() !== group
    || coordinates.get('artifactId')?.trim() !== name
    || (coordinates.get('version') ?? coordinates.get('parent:version'))?.trim() !== version) return undefined;
  const ids = licenses.map(({ name, url }) => spdxFromPomLicense(name, url));
  if (!ids.every(id => id !== undefined)) return undefined;
  return [...new Set(ids)].sort().join(' OR ') || undefined;
}

function isCoordinateContext(parents: readonly string[]): boolean {
  return parents.length === 2 || (parents.length === 3 && parents[1] === 'parent');
}
