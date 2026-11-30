import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, opendir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isLicenseDocument } from '@repometry/core/internal/model/project-license.js';
import { isClaimedText, maxClaimedFileBytes } from '@repometry/core/internal/model/source.js';
import { identifyLicenseText } from './license-fingerprint.js';

const decoder = new TextDecoder('utf-8', { fatal: true });
const maxDirectoryEntries = 65_536;
const maxArchiveBytes = 128 * 1024 * 1024;

/** Read a bounded regular file under the canonical path of a local package store. */
export async function readPackageFile(path: string, limit: number): Promise<Buffer | undefined> {
  const file = await openPackageFile(path);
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

async function openPackageFile(path: string) {
  if (await realpath(path).catch(() => undefined) !== path) return undefined;
  return open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => undefined);
}

export function packageSegment(value: string): boolean {
  return value !== '.' && value !== '..' && /^[\p{L}\p{N}._+@~-]+$/u.test(value);
}

/** Only explicit environment settings and the default home-based paths can select an external root. */
export async function packageStoreRoot(path: string): Promise<string | undefined> {
  return realpath(resolve(path)).catch(() => undefined);
}

export async function packageEntries(path: string, kind: 'file' | 'directory'): Promise<readonly string[] | undefined> {
  if (await realpath(path).catch(() => undefined) !== path) return undefined;
  const dir = await opendir(path).catch(() => undefined);
  if (dir === undefined) return undefined;
  try {
    const entries: string[] = [];
    let count = 0;
    for await (const entry of dir) {
      if (++count > maxDirectoryEntries) return undefined;
      if (kind === 'file' ? entry.isFile() : entry.isDirectory()) entries.push(entry.name);
    }
    return entries.sort();
  } catch {
    return undefined;
  }
}

export async function packageText(path: string): Promise<string | undefined> {
  const bytes = await readPackageFile(path, maxClaimedFileBytes);
  if (bytes === undefined || !isClaimedText(bytes)) return undefined;
  try {
    return decoder.decode(bytes);
  } catch {
    return undefined;
  }
}

export function packageRelativePath(root: string, value: string): string | undefined {
  const parts = value.split('/');
  if (parts[0] === '.') parts.shift();
  if (!parts.length || parts.some(part => !part || part === '.' || part === '..' || /[\\:\x00-\x1f\x7f]/.test(part))) return undefined;
  return join(root, ...parts);
}

export async function packageLicenseText(path: string): Promise<string | undefined> {
  const text = await packageText(path);
  if (text === undefined) return undefined;
  const identified = identifyLicenseText(text);
  return identified.length === 1 ? identified[0] : undefined;
}

export async function conventionalLicense(root: string): Promise<string | undefined> {
  const files = (await packageEntries(root, 'file'))?.filter(isLicenseDocument);
  if (files === undefined || files.length > 16) return undefined;
  const licenses = new Set<string>();
  for (const file of files) {
    const license = await packageLicenseText(join(root, file));
    if (license === undefined) return undefined;
    licenses.add(license);
  }
  return [...licenses].sort().join(' AND ') || undefined;
}

export async function matchesPackageArchive(path: string, integrity: string): Promise<boolean> {
  const [method, expected] = integrity.split(':');
  if (method !== 'sha256' && method !== 'sha512' || expected === undefined) return false;
  const file = await openPackageFile(path);
  if (file === undefined) return false;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size === 0 || info.size > maxArchiveBytes) return false;
    const hash = createHash(method);
    let offset = 0;
    const buffer = Buffer.alloc(64 * 1024);
    while (offset <= info.size) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, info.size + 1 - offset), offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
      hash.update(buffer.subarray(0, bytesRead));
    }
    if (offset !== info.size) return false;
    return method === 'sha256' ? hash.digest('hex') === expected.toLowerCase() : hash.digest('base64') === expected;
  } catch {
    return false;
  } finally {
    await file.close();
  }
}
