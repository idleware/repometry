import { locateJsonSpans, pointer } from '../json-spans.js';
import { isRecord, readJson } from '../json.js';
import type { LockError, LockFormat, LockGraph, LockInput, LockPackage, Loss } from '../model.js';
import { npmPurl } from './js-package.js';
import { npmEdges } from './npm-graph.js';
import type { NpmEntry } from './npm-graph.js';
import { describe } from './npm-package.js';
import type { LocatedEntry } from './npm-package.js';

export const npm: LockFormat = { id: 'npm', ecosystem: 'npm', files: ['package-lock.json', 'npm-shrinkwrap.json'],
  edges: true, direct: true, licenses: true, integrity: true };

const installName = /^(?:@[^/@]+\/)?[^/@]+$/;

function modernEntries(lock: NpmEntry): LocatedEntry[] {
  if (!isRecord(lock.packages)) throw new Error('The npm lockfile must contain a packages object');
  return Object.entries(lock.packages).flatMap(([path, entry]) => isRecord(entry)
    ? [{ path, at: pointer(['packages', path]), entry }]
    : []);
}

function legacyManifest({ path, manifests }: LockInput): NpmEntry | undefined {
  const name = path.slice(0, path.lastIndexOf('/') + 1) + 'package.json';
  if (!manifests || !Object.hasOwn(manifests, name)) return undefined;
  const manifest = readJson(manifests[name]!);
  if (!isRecord(manifest)) throw new Error('The npm package manifest must be a JSON object');
  return manifest;
}

function legacyEntries(lock: NpmEntry, manifest: NpmEntry | undefined): LocatedEntry[] {
  const entries: LocatedEntry[] = [{ path: '', at: '', entry: {
    name: lock.name ?? manifest?.name, version: lock.version ?? manifest?.version,
    dependencies: manifest?.dependencies, devDependencies: manifest?.devDependencies,
    optionalDependencies: manifest?.optionalDependencies, peerDependencies: manifest?.peerDependencies,
  } }];
  const visit = (dependencies: unknown, parent: string, parts: readonly string[]): void => {
    if (!isRecord(dependencies)) return;
    for (const [name, entry] of Object.entries(dependencies)) {
      if (!isRecord(entry)) continue;
      // Names occupy exactly one npm installation slot, even when scoped.
      if (!installName.test(name) || /[\\\u0000]/.test(name) || name === '.' || name === '..') {
        throw new Error('Invalid npm dependency name');
      }
      const path = `${parent ? `${parent}/` : ''}node_modules/${name}`;
      const location = [...parts, 'dependencies', name];
      entries.push({ path, at: pointer(location), entry });
      visit(entry.dependencies, path, location);
    }
  };
  visit(lock.dependencies, '', []);
  return entries;
}

export function readNpm(input: LockInput): LockGraph | LockError {
  const lock = readJson(input.text);
  if (!isRecord(lock)) throw new Error('The npm lockfile must be a JSON object');
  const version = lock.lockfileVersion;
  if (version !== 1 && version !== 2 && version !== 3) {
    return { error: { code: 'unsupported-version', message: 'Expected npm lockfileVersion 1, 2 or 3' } };
  }
  const manifest = version === 1 ? legacyManifest(input) : undefined;
  const located = version === 1 ? legacyEntries(lock, manifest) : modernEntries(lock);
  const entries = new Map(located.map(({ path, entry }) => [path, entry]));
  const rows = located.filter(({ entry }) => entry.link !== true).map(row => ({ ...row, ...describe(row, lock, version, input) }));
  const counts = new Map<string, number>();
  for (const { base } of rows) counts.set(base, (counts.get(base) ?? 0) + 1);
  const ids = new Map(rows.map(({ path, base, name, version }) => [path, counts.get(base) === 1 ? base
    : npmPurl(name, version, [['install_path', '/' + path]])]));
  const { roots, direct, edges, missingRequired } = npmEdges(entries, ids, version);
  const knownDirect = version !== 1 || manifest !== undefined;
  const spans = locateJsonSpans(input.text, new Set(rows.map(({ at }) => at)), version === 1 ? 128 : 2);
  const packages = rows.map(({ path, at, entry: _entry, base: _base, ...metadata }): LockPackage => {
    const id = ids.get(path)!;
    return { ...metadata, id, ...spans.get(at) ?? { line: 1, endLine: 1 },
      direct: direct.has(id) ? true : knownDirect || path === '' ? false : 'unknown' };
  });
  const losses: Loss[] = [];
  if (missingRequired || (!knownDirect && rows.length > 1)) losses.push('edges');
  if (!knownDirect && rows.length > 1) losses.push('direct');
  if (!roots.length) losses.push('roots');
  if (version === 1) losses.push('licenses');
  return { format: 'npm', formatVersion: version, ecosystem: 'npm', packages, edges, roots, losses };
}
