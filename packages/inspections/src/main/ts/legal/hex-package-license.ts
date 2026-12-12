import { homedir } from 'node:os';
import { join } from 'node:path';
import type { LockPackage } from '@repometry/lockparse';
import { matchesPackageArchive, packageSegment, packageStoreRoot, packageText } from './package-store-fs.js';
import { allDeclaredLicenses, localPackageLicense } from './package-store-evidence.js';
import type { PackageLicenseEvidence } from './package-store-evidence.js';

export async function hexPackageReader(project: string | undefined) {
  if (project === undefined) return undefined;
  const xdg = process.env.MIX_XDG === '1' || process.env.MIX_XDG === 'true';
  const defaultCache = xdg ? join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'hex') : join(homedir(), '.hex');
  const cache = await packageStoreRoot(process.env.HEX_HOME || defaultCache);
  return async (row: LockPackage): Promise<PackageLicenseEvidence | undefined> => {
    const { name, version } = row;
    const local = row.installName ?? name;
    const repository = new URLSearchParams(row.id.split('?')[1]).get('repository') ?? 'hexpm';
    if (row.source !== 'registry' || version === undefined || ![name, version, local, ...repository.split(':')].every(packageSegment)) return undefined;
    const root = join(project, 'deps', local);
    const manifest = await packageText(join(root, 'hex_metadata.config'));
    const metadata = manifest === undefined ? undefined : hexMetadata(manifest);
    if (metadata?.name !== name || metadata?.version !== version) return undefined;
    const cacheRepository = process.platform === 'win32' ? repository.replaceAll(':', '-') : repository;
    if (row.integrity !== undefined && (cache === undefined || !await matchesPackageArchive(
      join(cache, 'packages', cacheRepository, name + '-' + version + '.tar'), row.integrity))) return undefined;
    return localPackageLicense(root, metadata.license);
  };
}

const literal = '(?:<<"([^"\\\\]*)">>|"([^"\\\\]*)")';
const fieldPattern = new RegExp('^\\s*\\{\\s*' + literal + '\\s*,([\\s\\S]*)\\}\\s*$');
const stringPattern = new RegExp('^' + literal + '$');
const nesting = new Map([['{', 1], ['[', 1], ['(', 1], ['}', -1], [']', -1], [')', -1]]);

function unquote(raw: string): string | undefined {
  const match = stringPattern.exec(raw.trim());
  return match?.[1] ?? match?.[2];
}

function licenseList(raw: string): string | undefined {
  const list = raw.trim();
  if (!list.startsWith('[') || !list.endsWith(']')) return undefined;
  const names = list.slice(1, -1).split(',').map(unquote);
  if (!names.length || names.length > 16 || !names.every((name): name is string => typeof name === 'string' && name.trim() !== '')) return undefined;
  return allDeclaredLicenses(names);
}

/** Records a name, version or licenses term; false when the term repeats. */
function addField(slots: Map<string, string | undefined>, term: string): boolean {
  const field = fieldPattern.exec(term.trim());
  const key = field?.[1] ?? field?.[2];
  if (key !== 'name' && key !== 'version' && key !== 'licenses') return true;
  if (slots.has(key)) return false;
  slots.set(key, key === 'licenses' ? licenseList(field![3]!) : unquote(field![3]!));
  return true;
}

function hexMetadata(text: string): { name?: string; version?: string; license?: string } | undefined {
  const slots = new Map<string, string | undefined>();
  let depth = 0;
  let start = 0;
  const tokens = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|%[^\r\n]*|[{}\[\]()]|\.(?=\s|$)/g;
  for (const token of text.matchAll(tokens)) {
    const value = token[0];
    depth += nesting.get(value) ?? 0;
    if (value === '.' && depth === 0) {
      if (!addField(slots, text.slice(start, token.index))) return undefined;
      start = token.index + 1;
    }
    if (depth < 0 || depth > 128) return undefined;
  }
  if (depth !== 0 || text.slice(start).trim() !== '') return undefined;
  return { name: slots.get('name'), version: slots.get('version'), license: slots.get('licenses') };
}
