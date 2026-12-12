import { configuredMirror } from './public-registry.js';
import { readCargoLock } from './cargo-lock.js';
import { cargoEvidence } from './cargo-roots.js';
import type { LockEdge, LockFormat, LockGraph, LockInput, LockPackage, Loss, PackageSource } from '../model.js';

export const cargo: LockFormat = { id: 'cargo', ecosystem: 'cargo', files: ['Cargo.lock'],
  edges: true, direct: true, licenses: false, integrity: true };

const cratesIo = new Set(['registry+https://github.com/rust-lang/crates.io-index', 'sparse+https://index.crates.io/']);
const namePattern = /^[\p{L}\p{N}_-]+$/u;
const versionPattern = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/;
const dependencyPattern = /^([^\s]+)(?: ([^\s]+)(?: \(([^)]+)\))?)?$/;

interface CargoEntry {
  readonly locked: Omit<LockPackage, 'groups' | 'direct'>;
  readonly sourceId?: string;
  readonly dependencies: readonly string[];
}

function knownSource(source: string | undefined): PackageSource {
  if (source === undefined || source.startsWith('path+')) return 'path';
  if (source.startsWith('git+')) return 'git';
  if (source.startsWith('registry+') || source.startsWith('sparse+')) return 'registry';
  return 'unknown';
}

function identity(name: string, version: string, sourceId: string | undefined, source: PackageSource): string {
  const id = 'pkg:cargo/' + encodeURIComponent(name) + '@' + encodeURIComponent(version);
  if (sourceId === undefined || cratesIo.has(sourceId)) return id;
  const qualifier = source === 'git' ? 'vcs_url' : 'repository_url';
  return id + '?' + qualifier + '=' + encodeURIComponent(sourceId);
}

type ParsedLock = ReturnType<typeof readCargoLock>;

function readEntry({ fields, line, endLine }: ParsedLock['packages'][number],
  metadata: ParsedLock['metadata'], input: LockInput): CargoEntry {
  const name = fields.get('name');
  const version = fields.get('version');
  if (typeof name !== 'string' || !namePattern.test(name) || typeof version !== 'string' || !versionPattern.test(version)) {
    throw new Error('Missing or invalid Cargo package at line ' + line);
  }
  const sourceId = fields.get('source');
  if (sourceId !== undefined && (typeof sourceId !== 'string' || sourceId === '')) throw new Error('Invalid Cargo source at line ' + line);
  const source = knownSource(sourceId);
  const checksum = fields.get('checksum') ?? metadata.get('checksum ' + name + ' ' + version + ' (' + sourceId + ')');
  const integrity = typeof checksum === 'string' && /^[\da-f]{64}$/i.test(checksum) ? 'sha256:' + checksum : undefined;
  const dependencies = dependencyList(fields, line);
  const mirrorRegistry = source === 'registry' && configuredMirror(sourceId?.replace(/^(?:registry|sparse)\+/, ''), input.registryMirrors?.cargo);
  const publicRegistry = input.detectPublicRegistry && source === 'registry' && cratesIo.has(sourceId!);
  return { sourceId, dependencies, locked: { name, version, source, id: identity(name, version, sourceId, source),
    line, endLine, ...(integrity === undefined ? {} : { integrity }), ...(publicRegistry ? { publicRegistry: true as const } : {}), ...(mirrorRegistry ? { mirrorRegistry: true as const } : {}) } };
}

function dependencyList(fields: ParsedLock['packages'][number]['fields'], line: number): readonly string[] {
  const deps = fields.get('dependencies') ?? [];
  const replacement = fields.get('replace');
  if (!Array.isArray(deps) || (replacement !== undefined && typeof replacement !== 'string')) {
    throw new Error('Invalid Cargo dependency list at line ' + line);
  }
  return replacement === undefined ? deps : [...deps, replacement];
}

function dependencyIndex(entries: readonly CargoEntry[]): ReadonlyMap<string, string | null> {
  const keys = new Map<string, string | null>();
  const record = (key: string, id: string): void => {
    keys.set(key, keys.has(key) ? null : id);
  };
  for (const { locked: { id, name, version }, sourceId } of entries) {
    record(name, id);
    record(name + ' ' + version, id);
    if (sourceId !== undefined) record(name + ' ' + version + ' (' + sourceId + ')', id);
  }
  return keys;
}

function readEdges(entries: readonly CargoEntry[]) {
  const index = dependencyIndex(entries);
  const edges: LockEdge[] = [];
  let incomplete = false;
  for (const { locked: { id: from }, dependencies } of entries) {
    const found = new Set<string>();
    for (const reference of dependencies) if (!addTarget(found, index, reference)) incomplete = true;
    for (const to of found) edges.push({ from, to });
  }
  return { edges, incomplete };
}

/** Add the package a reference names; false when it names none or several. */
function addTarget(found: Set<string>, index: ReadonlyMap<string, string | null>, reference: string): boolean {
  if (!dependencyPattern.test(reference)) throw new Error('Invalid Cargo dependency reference: ' + reference);
  const to = index.get(reference);
  if (to) found.add(to);
  return Boolean(to);
}

export function readCargo(input: LockInput): LockGraph {
  const lock = readCargoLock(input.text);
  const root = lock.root === undefined ? undefined : readEntry(lock.root, lock.metadata, input);
  const entries = lock.packages.map(entry => readEntry(entry, lock.metadata, input));
  if (root !== undefined) entries.unshift(root);
  if (new Set(entries.map(({ locked }) => locked.id)).size !== entries.length) throw new Error('Duplicate Cargo package identity');
  const { edges, incomplete } = readEdges(entries);
  const lockedPackages = entries.map(entry => entry.locked);
  const { roots, completeRoots, direct, groups } = cargoEvidence(input, lockedPackages, edges, root?.locked.id);
  const completeDirect = completeRoots && !incomplete;
  const packages = lockedPackages.map((locked): LockPackage => ({
    ...locked, groups: [...groups.get(locked.id) ?? []].sort(),
    direct: direct.has(locked.id) ? true : completeDirect ? false : 'unknown',
  }));
  const losses: Loss[] = [];
  if (incomplete) losses.push('edges');
  if (!completeRoots) losses.push('roots');
  if (!completeDirect) losses.push('direct');
  const rootIds = new Set(roots);
  if (packages.some(({ id, groups }) => !rootIds.has(id) && groups.length === 0)) losses.push('groups');
  losses.push('licenses');
  return { format: 'cargo', ecosystem: 'cargo', packages, edges, roots, losses };
}
