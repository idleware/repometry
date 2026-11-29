import { isRecord, readJson } from '../json.js';
import { locateJsonSpans, pointer } from '../json-spans.js';
import type { LockEdge, LockFormat, LockGraph, LockInput, LockPackage, Loss } from '../model.js';

export const nuget: LockFormat = { id: 'nuget', ecosystem: 'nuget', files: ['packages.lock.json'],
  edges: true, direct: true, licenses: false, integrity: true };

type Direct = LockPackage['direct'];
interface Package {
  readonly id: string;
  readonly name: string;
  readonly version?: string;
  readonly type: string;
  readonly at: string;
  readonly hash?: string;
  readonly requires: readonly string[];
}

interface Framework {
  readonly label: string;
  readonly packages: ReadonlyMap<string, Package>;
}

function packageId(name: string, version?: string): string {
  const base = 'pkg:nuget/' + encodeURIComponent(name);
  return version === undefined ? base : base + '@' + encodeURIComponent(version);
}

function readPackage(name: string, canonicalName: string, row: unknown, path: readonly string[]): Package {
  if (!isRecord(row) || typeof row.type !== 'string' || row.type === '' || !/^[A-Za-z0-9_.-]+$/.test(name)) {
    throw new Error('Invalid NuGet lock entry');
  }
  const version = typeof row.resolved === 'string' && row.resolved !== '' ? row.resolved : undefined;
  if (version === undefined && row.type !== 'Project') throw new Error('Missing NuGet resolved version');
  if (row.dependencies !== undefined && !isRecord(row.dependencies)) throw new Error('Invalid NuGet dependencies');
  const hash = typeof row.contentHash === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(row.contentHash) ? row.contentHash : undefined;
  return { id: packageId(canonicalName, version), name, version, type: row.type, at: pointer([...path, name]),
    hash, requires: Object.keys(row.dependencies ?? {}).map(dependency => dependency.toLowerCase()) };
}

function readFramework(label: string, value: unknown, schema: number, names: Map<string, string>): Framework {
  if (!isRecord(value)) throw new Error('Invalid NuGet framework');
  const path = ['dependencies', label];
  let items = value;
  if (schema === 3) {
    if (typeof value.framework !== 'string' || !value.framework || !isRecord(value.dependencies)) throw new Error('Invalid NuGet framework alias');
    path.push('dependencies');
    items = value.dependencies;
  }
  const packages = new Map<string, Package>();
  for (const [name, row] of Object.entries(items)) {
    const key = name.toLowerCase();
    if (packages.has(key)) throw new Error('Duplicate NuGet package in framework');
    const canonicalName = names.get(key) ?? name;
    names.set(key, canonicalName);
    packages.set(key, readPackage(name, canonicalName, row, path));
  }
  return { label, packages };
}

function directType(type: string): Direct {
  if (type === 'Direct') return true;
  if (type === 'Transitive' || type === 'CentralTransitive') return false;
  return 'unknown';
}

interface Merged {
  readonly row: Package;
  readonly groups: Set<string>;
  readonly hashes: Set<string>;
  readonly direct: Set<Direct>;
}

function aggregate(frameworks: readonly Framework[]) {
  const edges: LockEdge[] = [];
  const seen = new Map<string, Set<string>>();
  const packages = new Map<string, Merged>();
  let incomplete = false;
  for (const { label, packages: scope } of frameworks) {
    for (const row of scope.values()) {
      const { id, type, requires, hash } = row;
      const entry = packages.get(id) ?? { row, groups: new Set<string>(), hashes: new Set<string>(), direct: new Set<Direct>() };
      entry.groups.add(label);
      entry.groups.add(type);
      if (hash !== undefined) entry.hashes.add(hash);
      entry.direct.add(directType(type));
      packages.set(id, entry);
      const links = seen.get(id) ?? new Set<string>();
      for (const name of requires) {
        const target = scope.get(name);
        if (target === undefined) incomplete = true;
        else if (!links.has(target.id)) {
          links.add(target.id);
          edges.push({ from: id, to: target.id });
        }
      }
      seen.set(id, links);
    }
  }
  return { packages: [...packages.values()], edges, incomplete };
}

function toPackage({ row, groups, hashes, direct }: Merged, span: Pick<LockPackage, 'line' | 'endLine'> | undefined): LockPackage {
  if (span === undefined) throw new Error('Missing NuGet package provenance');
  const { id, name, version, type } = row;
  return { id, name, ...(version === undefined ? {} : { version }), ...span,
    source: type === 'Project' ? 'path' : 'unknown', groups: [...groups],
    direct: direct.has(true) ? true : direct.has('unknown') ? 'unknown' : false,
    ...(hashes.size === 1 ? { integrity: 'sha512:' + hashes.values().next().value } : {}) };
}

export function readNuget({ text }: LockInput): LockGraph {
  const raw = readJson(text);
  if (!isRecord(raw) || (raw.version !== 1 && raw.version !== 2 && raw.version !== 3) || !isRecord(raw.dependencies)) {
    throw new Error('Unsupported NuGet lockfile');
  }
  const schema = raw.version;
  const names = new Map<string, string>();
  const frameworks = Object.entries(raw.dependencies).map(([key, value]) => readFramework(key, value, schema, names));
  const { packages: rawPackages, edges, incomplete } = aggregate(frameworks);
  const spans = locateJsonSpans(text, new Set(rawPackages.map(({ row }) => row.at)), schema === 3 ? 4 : 3);
  const packages = rawPackages.map(entry => toPackage(entry, spans.get(entry.row.at)));
  const losses: Loss[] = ['roots'];
  if (incomplete) losses.push('edges');
  if (packages.some(row => row.direct === 'unknown')) losses.push('direct');
  if (packages.length) losses.push('licenses');
  if (rawPackages.some(pkg => pkg.hashes.size > 1)) losses.push('integrity');
  return { format: 'nuget', ecosystem: 'nuget', packages, edges, roots: [], losses };
}
