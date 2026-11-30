import { readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { isLicenseDocument } from '@repometry/core/internal/model/project-license.js';
import { isClaimedText, maxClaimedFileBytes } from '@repometry/core/internal/model/source.js';
import type { Dependency } from '@repometry/core/internal/model/dependency-inventory.js';
import type { LockPackage } from '@repometry/lockparse';
import { identifyLicenseText } from './license-fingerprint.js';
import { readPackageFile } from './package-store-fs.js';

type GoPackage = LockPackage & Pick<Dependency, 'licenseSource'>;

function escapeGoPath(value: string): string {
  return value.replace(/[A-Z]/g, letter => '!' + letter.toLowerCase());
}

function eligible({ name, version, source, integrity, license }: LockPackage): boolean {
  return source !== 'path' && license === undefined && version !== undefined
    && /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+incompatible)?$/.test(version)
    && integrity !== undefined && /^h1:[A-Za-z0-9+/]{43}=$/.test(integrity)
    && name.split('/').every(part => part !== '.' && part !== '..' && /^[A-Za-z0-9._~-]+$/.test(part));
}

async function moduleCache(): Promise<string | undefined> {
  const gopath = process.env.GOPATH?.split(delimiter)[0] || join(homedir(), 'go');
  return realpath(resolve(process.env.GOMODCACHE || join(gopath, 'pkg', 'mod'))).catch(() => undefined);
}

async function moduleLicense(cache: string, row: LockPackage): Promise<GoPackage> {
  const name = escapeGoPath(row.name);
  const version = escapeGoPath(row.version!);
  const hash = await readPackageFile(join(cache, 'cache', 'download', name, '@v', version + '.ziphash'), 64);
  if (hash?.toString('utf8').trim() !== row.integrity) return row;
  const module = join(cache, name + '@' + version);
  if (await realpath(module).catch(() => undefined) !== module) return row;
  const entries = await readdir(module, { withFileTypes: true }).catch(() => undefined);
  if (entries === undefined) return row;

  const files = entries.filter(entry => entry.isFile() && isLicenseDocument(entry.name));
  const ids = new Set<string>();
  for (const file of files) {
    const bytes = await readPackageFile(join(module, file.name), maxClaimedFileBytes);
    const identified = bytes !== undefined && isClaimedText(bytes) ? identifyLicenseText(bytes.toString('utf8')) : [];
    if (identified.length !== 1) return { ...row, licenseSource: 'go-module-cache' };
    ids.add(identified[0]!);
  }
  const license = [...ids].sort().join(' AND ');
  return { ...row, licenseSource: 'go-module-cache', ...(license ? { license } : {}) };
}

export async function goModuleLicenses(packages: readonly LockPackage[]): Promise<readonly GoPackage[]> {
  if (!packages.some(eligible)) return packages;
  const cache = await moduleCache();
  if (cache === undefined) return packages;
  const result: GoPackage[] = [];
  for (const row of packages) result.push(eligible(row) ? await moduleLicense(cache, row) : row);
  return result;
}
