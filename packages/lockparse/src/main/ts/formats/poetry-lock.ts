import { fileDigests, pypi, pypiIds, pythonName, tableField, tableRequirement } from './python-package.js';
import type { PythonRequirement } from './python-package.js';
import { readTomlDocument } from './toml-document.js';
import { textField } from './toml-values.js';
import type { TomlObject, TomlValue } from './toml-values.js';
import type { LockPackage, PackageSource } from '../model.js';

interface Entry {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly source: PackageSource;
  readonly sourceReference?: string;
  readonly ranges: Pick<LockPackage, 'line' | 'endLine'>;
  readonly groups?: string[];
  readonly hashes: string[];
  readonly dependencies: PythonRequirement[];
}

function packageSource(type: string | undefined): PackageSource {
  switch (type) {
    case undefined: case 'legacy': case 'index': return 'registry';
    case 'git': return 'git';
    case 'directory': case 'file': return 'path';
    case 'url': return 'url';
    default: return 'unknown';
  }
}

function groupNames(pkg: TomlObject): string[] | undefined {
  const groups = pkg.get('groups');
  if (groups === undefined) {
    const category = textField(pkg, 'category');
    return category === undefined ? undefined : [category];
  }
  if (!Array.isArray(groups) || !groups.every((group): group is string => typeof group === 'string' && group !== '')) {
    throw new Error('Invalid Poetry dependency groups');
  }
  return [...new Set(groups)];
}

function dependencyRows(pkg: TomlObject): PythonRequirement[] {
  const items = tableField(pkg, 'dependencies');
  return items === undefined ? [] : [...items].flatMap(([name, spec]) => tableRequirement(name, spec));
}

function readPackage(pkg: TomlValue, document: ReturnType<typeof readTomlDocument>) {
  if (!(pkg instanceof Map)) throw new Error('Invalid Poetry package');
  const name = textField(pkg, 'name');
  const version = textField(pkg, 'version');
  const ranges = document.spans.get(pkg);
  if (!name || !version || !ranges) throw new Error('Incomplete Poetry package');
  const source = tableField(pkg, 'source');
  const type = textField(source, 'type');
  const sourceReference = textField(source, 'reference');
  const sourceKey = [type, textField(source, 'url'), sourceReference, textField(source, 'resolved_reference'),
    textField(source, 'subdirectory'), pkg.get('markers') instanceof Map ? [...pkg.get('markers') as TomlObject] : pkg.get('markers')];
  return { name, version, normalized: pythonName(name), ranges, source: packageSource(type), sourceReference, sourceKey,
    groups: groupNames(pkg), hashes: fileDigests(pkg.get('files')), dependencies: dependencyRows(pkg) };
}

export function readPoetryLock(text: string): Entry[] {
  const document = readTomlDocument(text);
  const metadata = tableField(document.root, 'metadata');
  const version = textField(metadata, 'lock-version');
  if (!version || !/^[12]\.\d+$/.test(version)) throw new Error('Unsupported Poetry lock version');
  const rows = document.root.get('package') ?? [];
  if (!Array.isArray(rows)) throw new Error('Invalid Poetry package list');
  const packages = rows.map(pkg => readPackage(pkg, document));
  const ids = pypiIds(packages, pkg => pypi(pkg.name, pkg.version), pkg => pkg.sourceKey);
  const names = new Map<string, number>();
  for (const { normalized } of packages) names.set(normalized, (names.get(normalized) ?? 0) + 1);
  const legacy = tableField(metadata, 'files') ?? tableField(metadata, 'hashes');
  const legacyHashes = new Map([...legacy ?? []].map(([name, hashes]) => [pythonName(name), fileDigests(hashes)]));
  return packages.map(({ sourceKey: _sourceKey, normalized, ...pkg }, index) => ({
    ...pkg, id: ids[index]!,
    hashes: pkg.hashes.length || names.get(normalized) !== 1 ? pkg.hashes : legacyHashes.get(normalized) ?? [],
  }));
}
