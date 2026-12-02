import { isPackageName } from './js-package.js';
import { lockfileMajor, packageKey, parseDepPath, plainVersion } from './pnpm-keys.js';
import type { PnpmMajor } from './pnpm-keys.js';
import { readYamlDocuments } from './pnpm-yaml.js';
import type { YamlDocument, YamlMap, YamlSpan, YamlValue } from './pnpm-yaml.js';
import type { PackageSource } from '../model.js';

export type DependencyKind = 'prod' | 'dev' | 'optional' | 'peer';

export interface Reference {
  readonly alias: string;
  readonly reference: string;
  readonly kind: DependencyKind;
}

export interface Importer extends YamlSpan {
  readonly path: string;
  readonly references: readonly Reference[];
}

export interface Entry extends YamlSpan {
  readonly key: string;
  readonly name: string;
  readonly version?: string;
  readonly peers: string;
  readonly source: PackageSource;
  readonly integrity?: string;
  readonly tarball?: string;
  readonly revision?: string;
  readonly references: readonly Reference[];
  /** The `dev:` and `optional:` flags pnpm 5 and 6 record on each package. */
  readonly flags?: { readonly dev: boolean; readonly optional: boolean };
}

export interface PnpmLock {
  readonly major: PnpmMajor;
  /** Undefined when the lockfile does not say what its projects depend on. */
  readonly importers?: readonly Importer[];
  readonly entries: ReadonlyMap<string, Entry>;
}

const importerSections = [['dependencies', 'prod'], ['devDependencies', 'dev'], ['optionalDependencies', 'optional']] as const;

function mapping(value: YamlValue | undefined, what: string): YamlMap | undefined {
  if (value === undefined || value === null) return undefined;
  if (value instanceof Map) return value;
  throw new Error('Invalid pnpm ' + what);
}

function text(value: YamlValue | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function span(document: YamlDocument, map: YamlMap, key: string): YamlSpan {
  const found = document.spans.get(map)?.get(key);
  if (found === undefined) throw new Error('Missing pnpm entry position');
  return found;
}

function readImporter(path: string, entry: YamlMap | undefined, range: YamlSpan): Importer {
  const references: Reference[] = [];
  for (const [section, kind] of importerSections) {
    for (const [alias, value] of mapping(entry?.get(section), 'importer dependencies') ?? []) {
      const reference = value instanceof Map ? text(value.get('version')) : text(value);
      if (reference === undefined) throw new Error('Invalid pnpm importer dependency');
      references.push({ alias, reference, kind });
    }
  }
  return { path, references, line: range.line, endLine: range.endLine };
}

function readImporters(document: YamlDocument, major: PnpmMajor): Importer[] | undefined {
  const { root } = document;
  const importers = mapping(root.get('importers'), 'importers');
  if (importers !== undefined) {
    return [...importers].map(([path, entry]) => readImporter(path, mapping(entry, 'importer'), span(document, importers, path)));
  }
  if (major === 9) return undefined;
  // pnpm 5 and 6 write a single project's dependencies at the top level.
  const ranges = ['specifiers', ...importerSections.map(([section]) => section)].filter(key => root.has(key))
    .map(key => span(document, root, key));
  const line = Math.min(...ranges.map(range => range.line), Infinity);
  return [readImporter('.', root, line === Infinity ? { line: 1, endLine: 1 }
    : { line, endLine: Math.max(...ranges.map(range => range.endLine)) })];
}

function entryReferences(entry: YamlMap | undefined, peerNames: ReadonlySet<string>): Reference[] {
  const references: Reference[] = [];
  for (const [section, kind] of [['dependencies', 'prod'], ['optionalDependencies', 'optional']] as const) {
    for (const [alias, value] of mapping(entry?.get(section), 'package dependencies') ?? []) {
      const reference = text(value);
      if (reference === undefined) throw new Error('Invalid pnpm package dependency');
      references.push({ alias, reference, kind: kind === 'prod' && peerNames.has(alias) ? 'peer' : kind });
    }
  }
  return references;
}

function sourceOf(key: string, version: string | undefined, resolution: YamlMap | undefined): PackageSource {
  const tarball = text(resolution?.get('tarball'));
  const type = text(resolution?.get('type'));
  if (type === 'directory' || resolution?.has('directory') || key.startsWith('file:') || version?.startsWith('file:')) return 'path';
  if (type === 'git' || resolution?.has('repo')) return 'git';
  if (tarball !== undefined) {
    if (tarball.startsWith('file:')) return 'path';
    if (text(resolution?.get('gitHosted')) === 'true' || /^https:\/\/codeload\.github\.com\//.test(tarball)) return 'git';
    return plainVersion(version) === undefined ? 'url' : 'registry';
  }
  return resolution?.has('integrity') ? 'registry' : 'unknown';
}

function readEntry(key: string, major: PnpmMajor, meta: YamlMap | undefined, snapshot: YamlMap | undefined,
  range: YamlSpan): Entry {
  const parsed = parseDepPath(key, major);
  const name = text(meta?.get('name')) ?? parsed?.name;
  if (name === undefined || !isPackageName(name)) throw new Error('A pnpm package has no name');
  const version = text(meta?.get('version')) ?? plainVersion(parsed?.version);
  const resolution = mapping(meta?.get('resolution'), 'resolution');
  const tarball = text(resolution?.get('tarball'));
  const integrity = text(resolution?.get('integrity'));
  const source = sourceOf(key, parsed?.version, resolution);
  const revision = source !== 'git' ? undefined
    : text(resolution?.get('commit')) ?? /\/tar\.gz\/([0-9a-f]{7,64})$/.exec(tarball ?? '')?.[1];
  const peerNames = new Set(mapping(meta?.get('peerDependencies'), 'peer dependencies')?.keys());
  const flags = major === 9 ? undefined
    : { dev: text(meta?.get('dev')) === 'true', optional: text(meta?.get('optional')) === 'true' };
  return { key, name, ...(version === undefined ? {} : { version }), peers: parsed?.peers ?? '', source,
    ...(integrity === undefined ? {} : { integrity }), ...(tarball === undefined ? {} : { tarball }),
    ...(revision === undefined ? {} : { revision }), references: entryReferences(snapshot ?? meta, peerNames),
    ...(flags === undefined ? {} : { flags }), line: range.line, endLine: range.endLine };
}

function readEntries(document: YamlDocument, major: PnpmMajor): Map<string, Entry> {
  const entries = new Map<string, Entry>();
  const packages = mapping(document.root.get('packages'), 'packages');
  const snapshots = mapping(document.root.get('snapshots'), 'snapshots');
  if (major !== 9) {
    for (const [key, meta] of packages ?? []) {
      entries.set(key, readEntry(key, major, mapping(meta, 'package'), undefined, span(document, packages!, key)));
    }
    return entries;
  }
  if (packages?.size && snapshots === undefined) throw new Error('A pnpm 9 lockfile without snapshots');
  const described = new Set<string>();
  for (const [key, snapshot] of snapshots ?? []) {
    const base = packageKey(key);
    described.add(base);
    entries.set(key, readEntry(key, major, mapping(packages?.get(base), 'package'), mapping(snapshot, 'snapshot') ?? new Map(),
      span(document, snapshots!, key)));
  }
  for (const [key, meta] of packages ?? []) {
    if (described.has(key) || entries.has(key)) continue;
    entries.set(key, readEntry(key, major, mapping(meta, 'package'), new Map(), span(document, packages!, key)));
  }
  return entries;
}

export function readPnpmLock(input: string): PnpmLock {
  // pnpm 10 may put its own environment lockfile first; the project lockfile is the last document.
  const document = readYamlDocuments(input).at(-1);
  if (document === undefined) throw new Error('Empty pnpm lockfile');
  const major = lockfileMajor(document.root.get('lockfileVersion'));
  const importers = readImporters(document, major);
  return { major, entries: readEntries(document, major), ...(importers === undefined ? {} : { importers }) };
}
