import { isRecord, readJson } from '../json.js';
import { locateJsonSpans, pointer } from '../json-spans.js';
import { pypi, pypiIds, pythonName } from './python-package.js';
import { directPackages } from './pipenv-manifest.js';
import type { LockFormat, LockGraph, LockInput, LockPackage, Loss, PackageSource } from '../model.js';

export const pipenv: LockFormat = { id: 'pipenv', ecosystem: 'pypi', files: ['Pipfile.lock'],
  edges: false, direct: true, licenses: false, integrity: true };

const locatorKinds = new Map<string, PackageSource>([
  ['git', 'git'], ['hg', 'unknown'], ['svn', 'unknown'], ['bzr', 'unknown'], ['path', 'path'], ['file', 'url'],
]);

const manifestLocators = [...locatorKinds.keys(), 'index'];

interface Identity {
  readonly kind: PackageSource;
  readonly key: readonly (string | undefined)[];
}
export interface Entry {
  readonly name: string;
  readonly version?: string;
  readonly coordinate: Identity;
  readonly at: string;
  readonly hashes: Set<string>;
  readonly groups: Set<string>;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function identity(value: Record<string, unknown>, defaultIndex: string | undefined): Identity {
  const kinds = [...locatorKinds.keys()].filter(key => optionalString(value[key]) !== undefined);
  if (kinds.length > 1) throw new Error('Conflicting Pipenv package origins');
  const [locator] = kinds;
  if (locator === undefined) return { kind: 'registry', key: ['index', optionalString(value.index) ?? defaultIndex] };
  const address = optionalString(value[locator]);
  const localFile = locator === 'file' && address?.startsWith('file:');
  return { kind: localFile ? 'path' : locatorKinds.get(locator)!,
    key: [locator, address, optionalString(value.ref), optionalString(value.subdirectory)] };
}

function versionFromLock(value: unknown): string | undefined {
  const text = optionalString(value);
  if (text === undefined) return undefined;
  const version = /^={2,3}([^=\s]+)$/.exec(text)?.[1];
  if (!version) throw new Error('Pipenv lock version must be exact');
  return version;
}

function categories(lock: Record<string, unknown>, defaultIndex: string | undefined) {
  const byGroup = new Map<string, Map<string, Entry>>();
  const byCoordinate = new Map<string, Entry>();
  for (const [group, value] of Object.entries(lock)) {
    if (group === '_meta') continue;
    if (!isRecord(value)) throw new Error('Invalid Pipenv category');
    const section = new Map<string, Entry>();
    byGroup.set(group, section);
    for (const [name, row] of Object.entries(value)) {
      if (section.has(pythonName(name))) throw new Error('Invalid or duplicate Pipenv package');
      section.set(pythonName(name), readEntry(group, name, row, byCoordinate, defaultIndex));
    }
  }
  return { byGroup, packages: [...byCoordinate.values()] };
}

/** The entry of one locked package, shared by every category that locks the same coordinate. */
function readEntry(group: string, name: string, row: unknown, byCoordinate: Map<string, Entry>, defaultIndex: string | undefined): Entry {
  if (!isRecord(row)) throw new Error('Invalid or duplicate Pipenv package');
  const coordinate = identity(row, defaultIndex);
  const version = versionFromLock(row.version);
  if (coordinate.kind === 'registry' && version === undefined) throw new Error('Missing Pipenv package version');
  const key = JSON.stringify([pythonName(name), version, coordinate.key]);
  const entry = byCoordinate.get(key) ?? { name, coordinate, version, at: pointer([group, name]),
    hashes: new Set<string>(), groups: new Set<string>() };
  recordHashes(entry.hashes, row.hashes);
  entry.groups.add(group);
  byCoordinate.set(key, entry);
  return entry;
}

function recordHashes(hashes: Set<string>, value: unknown): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) throw new Error('Invalid Pipenv artifact hashes');
  for (const hash of value) {
    if (typeof hash !== 'string' || !/^[a-z][a-z0-9-]+:[a-f0-9]+$/i.test(hash)) throw new Error('Invalid Pipenv artifact hash');
    hashes.add(hash);
  }
}

function supportedSpec(spec: unknown): boolean {
  return typeof spec === 'number' && Number.isInteger(spec) && spec >= 1 && spec <= 6;
}

export function readPipenv(input: LockInput): LockGraph {
  const lock = readJson(input.text);
  const metadata = isRecord(lock) ? lock._meta : undefined;
  if (!isRecord(lock) || !isRecord(metadata) || !supportedSpec(metadata['pipfile-spec'])) throw new Error('Unsupported Pipenv lockfile metadata');
  const firstIndex = Array.isArray(metadata.sources) ? metadata.sources[0] : undefined;
  const defaultIndex = isRecord(firstIndex) ? optionalString(firstIndex.name) : undefined;
  const { byGroup, packages: raw } = categories(lock, defaultIndex);
  const spans = locateJsonSpans(input.text, new Set(raw.map(pkg => pkg.at)), 2);
  const ids = pypiIds(raw, pkg => pypi(pkg.name, pkg.version), pkg => pkg.coordinate.key);
  const { direct, complete } = directPackages(input, byGroup, manifestLocators);
  const packages = raw.map((pkg, index): LockPackage => {
    const span = spans.get(pkg.at);
    if (span === undefined) throw new Error('Missing Pipenv package provenance');
    const { name, version, coordinate, groups, hashes } = pkg;
    return { id: ids[index]!, name, ...(version === undefined ? {} : { version }), source: coordinate.kind, ...span,
      groups: [...groups], direct: direct.has(pkg) ? true : complete ? false : 'unknown',
      ...(hashes.size === 1 ? { integrity: hashes.values().next().value } : {}) };
  });
  const losses: Loss[] = ['edges', 'roots'];
  if (!complete) losses.push('direct');
  if (packages.length) losses.push('licenses');
  if (raw.some(pkg => pkg.hashes.size > 1)) losses.push('integrity');
  return { format: 'pipenv', ecosystem: 'pypi', packages, edges: [], roots: [], losses };
}
