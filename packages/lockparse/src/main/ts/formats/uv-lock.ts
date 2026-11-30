import { exactPythonVersion, fileDigests, pypi, pypiIds, pythonName, tableField } from './python-package.js';
import { readTomlDocument } from './toml-document.js';
import { field, object, textField } from './toml-values.js';
import type { TomlObject, TomlValue } from './toml-values.js';
import type { LockPackage, PackageSource } from '../model.js';

export interface Reference {
  readonly name: string;
  readonly version?: string;
  readonly sourceKey?: string;
  readonly group?: string;
}

interface Source {
  readonly key: string;
  readonly kind: PackageSource;
  readonly path?: string;
  readonly registry?: string;
}

const sourceTypes = new Map<string, PackageSource>([
  ['registry', 'registry'], ['git', 'git'], ['url', 'url'], ['path', 'path'], ['directory', 'path'],
  ['editable', 'path'], ['virtual', 'path'],
]);

function sourceOf(value: TomlValue | undefined): Source {
  const table = object(value);
  if (!table?.size) throw new Error('Missing uv package source');
  const type = [...sourceTypes.keys()].filter(key => table.has(key));
  if (type.length > 1) throw new Error('Conflicting uv package origins');
  const [tag] = type;
  const kind = tag === undefined ? 'unknown' : sourceTypes.get(tag)!;
  const path = tag === 'virtual' || tag === 'editable' || tag === 'directory' ? textField(table, tag) : undefined;
  const key = JSON.stringify([...table].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  const registry = tag === 'registry' ? textField(table, tag) : undefined;
  return { key, kind, path, registry };
}

function references(value: TomlValue | undefined, group?: string): Reference[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Invalid uv dependency list');
  return value.map(item => {
    const name = textField(item, 'name');
    if (name === undefined) throw new Error('Missing uv dependency name');
    const from = field(item, 'source');
    return { name: pythonName(name), version: textField(item, 'version') ?? exactPythonVersion(textField(item, 'specifier')),
      sourceKey: from === undefined ? undefined : sourceOf(from).key, group };
  });
}

function groupedReferences(value: TomlObject | undefined, preserveGroups: boolean): Reference[] {
  return [...value ?? []].flatMap(([name, items]) => references(items, preserveGroups ? name : undefined));
}

function artifactDigests(pkg: TomlObject): string[] {
  const wheel = pkg.get('wheels');
  return fileDigests([pkg.get('sdist') ?? '', ...(Array.isArray(wheel) ? wheel : [])]);
}

export interface UvEntry {
  readonly id: string;
  readonly name: string;
  readonly version?: string;
  readonly ranges: Pick<LockPackage, 'line' | 'endLine'>;
  readonly source: Source;
  readonly requests: readonly Reference[];
  readonly digests: readonly string[];
}

function readPackage(pkg: TomlValue, document: ReturnType<typeof readTomlDocument>) {
  if (!(pkg instanceof Map)) throw new Error('Invalid uv package');
  const name = textField(pkg, 'name');
  const version = textField(pkg, 'version');
  const ranges = document.spans.get(pkg);
  if (!name || !ranges) throw new Error('Incomplete uv package');
  const requests = [...references(pkg.get('dependencies')),
    ...groupedReferences(tableField(pkg, 'optional-dependencies'), false),
    ...groupedReferences(tableField(pkg, 'dev-dependencies'), true)];
  return { name, version, ranges, requests, source: sourceOf(pkg.get('source')), digests: artifactDigests(pkg) };
}

function memberNames(value: TomlValue | undefined): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((name): name is string => typeof name === 'string')) {
    throw new Error('Invalid uv workspace membership');
  }
  return value.map(pythonName);
}

export function readUvLock(text: string): { packages: UvEntry[]; members: readonly string[]; manifestRequests: readonly Reference[] } {
  const document = readTomlDocument(text);
  const version = document.root.get('version');
  if (version === undefined || typeof version !== 'object' || !('raw' in version) || version.raw !== '1') {
    throw new Error('Unsupported uv lock version');
  }
  const list = document.root.get('package') ?? [];
  if (!Array.isArray(list)) throw new Error('Invalid uv package list');
  const raw = list.map(pkg => readPackage(pkg, document));
  const ids = pypiIds(raw, pkg => pypi(pkg.name, pkg.version), pkg => [pkg.source.key]);
  const manifest = tableField(document.root, 'manifest');
  const manifestRequests = [...references(manifest?.get('requirements')),
    ...groupedReferences(tableField(manifest, 'dependency-groups'), true)];
  return { packages: raw.map((pkg, index) => ({ ...pkg, id: ids[index]! })), members: memberNames(manifest?.get('members')),
    manifestRequests };
}
