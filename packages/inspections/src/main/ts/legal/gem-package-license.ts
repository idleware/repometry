import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import type { LockPackage } from '@repometry/lockparse';
import { matchesPackageArchive, packageEntries, packageSegment, packageStoreRoot, packageText } from './package-store-fs.js';
import { allDeclaredLicenses, localPackageLicense } from './package-store-evidence.js';
import type { PackageLicenseEvidence } from './package-store-evidence.js';

export async function gemPackageReader(project: string | undefined) {
  const home = homedir();
  const bundle = process.env.BUNDLE_PATH;
  const configured = [process.env.GEM_HOME, ...(process.env.GEM_PATH?.split(delimiter) ?? []),
    bundle ? resolve(project ?? process.cwd(), bundle) : undefined];
  const local = project === undefined ? [] : [join(project, 'vendor', 'bundle')];
  const defaults = [join(home, '.gem', 'ruby'), join(process.env.XDG_DATA_HOME || join(home, '.local', 'share'), 'gem', 'ruby'),
    '/Library/Ruby/Gems', '/var/lib/gems', '/usr/local/lib/ruby/gems', '/usr/lib/ruby/gems'];
  const external = (await Promise.all([...configured, ...defaults].filter((path): path is string => Boolean(path))
    .map(packageStoreRoot))).filter((path): path is string => path !== undefined);
  const roots = new Set<string>();
  for (const base of [...local, ...external]) {
    roots.add(base);
    for (const parent of [base, join(base, 'ruby')]) {
      for (const name of (await packageEntries(parent, 'directory') ?? [])) {
        if (/^\d+\.\d+\.\d+$/.test(name)) roots.add(join(parent, name));
      }
    }
  }
  return async (row: LockPackage): Promise<PackageLicenseEvidence | undefined> => {
    if (row.source !== 'registry' || row.version === undefined || !packageSegment(row.name) || !packageSegment(row.version)) return undefined;
    const platform = new URLSearchParams(row.id.split('?')[1]).get('platform');
    if (platform !== null && !packageSegment(platform)) return undefined;
    const key = row.name + '-' + row.version + (platform === null ? '' : '-' + platform);
    let result: PackageLicenseEvidence | undefined;
    for (const root of roots) {
      const found = await cachedGemLicense(root, key, row);
      if (found === undefined) continue;
      if (result !== undefined && (result.license !== found.license || result.licenseSource !== found.licenseSource)) return undefined;
      result = found;
    }
    return result;
  };
}

async function cachedGemLicense(root: string, key: string, row: LockPackage): Promise<PackageLicenseEvidence | undefined> {
  const spec = key + '.gemspec';
  const text = await packageText(join(root, 'specifications', spec)) ?? await packageText(join(root, 'specifications', 'default', spec));
  const declaration = text === undefined ? undefined : gemspecMetadata(text, row.name, row.version!);
  if (declaration === undefined) return undefined;
  if (row.integrity !== undefined && !await matchesPackageArchive(join(root, 'cache', key + '.gem'), row.integrity)) return undefined;
  return localPackageLicense(join(root, 'gems', key), declaration.license);
}

const literal = String.raw`(?:"([^"\\#\r\n]*)"|\'([^\'\\\r\n]*)\'|%q\{([^{}\\\r\n]*)\})(?:\.freeze)?`;

function readLiteral(value: string): string | undefined {
  const match = new RegExp('^' + literal + '$').exec(value);
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

function rubyList(value: string): string[] | undefined {
  if (!value.startsWith('[') || !value.endsWith(']')) return undefined;
  const content = value.slice(1, -1).trim();
  const token = new RegExp(literal + '\\s*(,|$)\\s*', 'y');
  const values: string[] = [];
  while (token.lastIndex < content.length) {
    const match = token.exec(content);
    if (match === null || values.length >= 16) return undefined;
    const value = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (!value) return undefined;
    values.push(value);
  }
  return values;
}

function gemspecMetadata(text: string, name: string, version: string): { readonly license?: string } | undefined {
  const variable = /^[ \t]*Gem::Specification\.new\s+do\s+\|([A-Za-z_]\w*)\|[ \t]*$/m.exec(text)?.[1];
  if (variable === undefined) return undefined;
  const pattern = new RegExp('^[ \\t]*' + variable + '\\.(name|version|license|licenses)[ \\t]*=[ \\t]*'
    + '(\\[[^\\]]*\\]|[^\\r\\n]*?)[ \\t]*(?:#.*)?$', 'gm');
  const fields = new Map<string, string | undefined>();
  for (const [, key, value] of text.matchAll(pattern)) {
    const literal = key === 'licenses' ? allDeclaredLicenses(rubyList(value!) ?? []) : readLiteral(value!);
    if (fields.has(key!) && fields.get(key!) !== literal) return undefined;
    fields.set(key!, literal);
  }
  if (fields.get('name') !== name || fields.get('version') !== version) return undefined;
  const licenses = [fields.get('license'), fields.get('licenses')].filter((value): value is string => Boolean(value));
  const license = allDeclaredLicenses(licenses);
  return license ? { license } : {};
}
