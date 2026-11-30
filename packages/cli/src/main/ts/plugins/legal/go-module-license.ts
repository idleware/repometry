import { constants } from 'node:fs';
import { open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { isLicenseDocument } from '@repometry/core/internal/model/project-license.js';
import { isClaimedText, maxClaimedFileBytes } from '@repometry/core/internal/model/source.js';
import type { Dependency } from '@repometry/core/internal/model/dependency-inventory.js';
import type { LockPackage } from '@repometry/lockparse';
import { identifyLicenseText } from './license-fingerprint.js';

type GoPackage = LockPackage & Pick<Dependency, 'licenseSource'>;

export function missingGoModuleLicense({ license, licenseSource }: Pick<Dependency, 'license' | 'licenseSource'>): boolean {
  return license === undefined && licenseSource === undefined;
}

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

async function readFileBounded(path: string, limit: number): Promise<Buffer | undefined> {
  if (await realpath(path).catch(() => undefined) !== path) return undefined;
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => undefined);
  if (file === undefined) return undefined;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit) return undefined;
    const buffer = Buffer.alloc(info.size + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return bytesRead === info.size ? buffer.subarray(0, bytesRead) : undefined;
  } catch {
    return undefined;
  } finally {
    await file.close();
  }
}

async function moduleLicense(cache: string, row: LockPackage): Promise<GoPackage> {
  const name = escapeGoPath(row.name);
  const version = escapeGoPath(row.version!);
  const hash = await readFileBounded(join(cache, 'cache', 'download', name, '@v', version + '.ziphash'), 64);
  if (hash?.toString('utf8').trim() !== row.integrity) return row;
  const module = join(cache, name + '@' + version);
  if (await realpath(module).catch(() => undefined) !== module) return row;
  const entries = await readdir(module, { withFileTypes: true }).catch(() => undefined);
  if (entries === undefined) return row;

  const files = entries.filter(entry => entry.isFile() && isLicenseDocument(entry.name));
  const ids = new Set<string>();
  for (const file of files) {
    const bytes = await readFileBounded(join(module, file.name), maxClaimedFileBytes);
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
