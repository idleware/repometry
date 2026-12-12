import { readJson, isRecord } from '../json.js';
import { dev, isPackageName, npmGroups, npmPurl, optional, peer } from './js-package.js';
import type { KindEdge, Qualifier } from './js-package.js';
import { referenceKey } from './pnpm-keys.js';
import type { PnpmMajor } from './pnpm-keys.js';
import { readPnpmLock } from './pnpm-lock.js';
import type { DependencyKind, Entry, Importer } from './pnpm-lock.js';
import { configuredMirror, registryHost } from './public-registry.js';
import type { LockEdge, LockFormat, LockGraph, LockInput, LockPackage, Loss } from '../model.js';

export const pnpm: LockFormat = { id: 'pnpm', ecosystem: 'npm', files: ['pnpm-lock.yaml'],
  edges: true, direct: true, licenses: false, integrity: true };

interface Node {
  readonly name: string;
  readonly version?: string;
  readonly qualifier: Qualifier | undefined;
  readonly fallback: Qualifier;
}

const kinds: Record<DependencyKind, number> = { prod: 0, dev, optional, peer };

function normalize(path: string): string | undefined {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') parts.push(part);
    else if (parts.pop() === undefined) return undefined;
  }
  return parts.length === 0 ? '.' : parts.join('/');
}

function manifestOf(input: LockInput, importer: string): { name?: string; version?: string } {
  const folder = input.path.slice(0, input.path.lastIndexOf('/') + 1);
  const path = normalize(folder + importer + '/package.json');
  if (path === undefined || !input.manifests || !Object.hasOwn(input.manifests, path)) return {};
  try {
    const manifest = readJson(input.manifests[path]!);
    if (!isRecord(manifest) || typeof manifest.name !== 'string' || !isPackageName(manifest.name)) return {};
    return { name: manifest.name, ...(typeof manifest.version === 'string' && manifest.version ? { version: manifest.version } : {}) };
  } catch {
    return {};
  }
}

/** Package URLs; entries sharing a name and version are told apart by their peers, importer or lockfile key. */
function assignIds(nodes: readonly Node[]): string[] {
  const purl = ({ name, version }: Node, qualifier?: Qualifier): string => npmPurl(name, version, qualifier ? [qualifier] : []);
  const bases = nodes.map(node => purl(node));
  const counts = new Map<string, number>();
  for (const base of bases) counts.set(base, (counts.get(base) ?? 0) + 1);
  const first = nodes.map((node, index) => counts.get(bases[index]!) === 1 ? bases[index]! : purl(node, node.qualifier));
  const repeated = new Map<string, number>();
  for (const id of first) repeated.set(id, (repeated.get(id) ?? 0) + 1);
  const ids = first.map((id, index) => repeated.get(id) === 1 ? id : purl(nodes[index]!, nodes[index]!.fallback));
  if (new Set(ids).size !== ids.length) throw new Error('Duplicate pnpm package identity');
  return ids;
}

class Resolver {
  readonly edges: LockEdge[] = [];
  readonly links = new Map<string, KindEdge[]>();
  unresolved = false;

  constructor(private readonly major: PnpmMajor, private readonly entries: ReadonlyMap<string, string>,
    private readonly importers: ReadonlyMap<string, string>) {}

  /** Links resolve against the importer's directory, or against the lockfile's directory inside packages. */
  record(from: string, base: string, references: Entry['references']): void {
    const links: KindEdge[] = [];
    const seen = new Set<string>();
    for (const { alias, reference, kind } of references) {
      const to = this.target(base, alias, reference);
      if (to === undefined) {
        this.unresolved = true;
        continue;
      }
      if (to === from) continue;
      links.push({ to, kind: kinds[kind] });
      if (seen.has(to)) continue;
      seen.add(to);
      this.edges.push({ from, to });
    }
    this.links.set(from, links);
  }

  private target(base: string, alias: string, reference: string): string | undefined {
    return reference.startsWith('link:') ? this.importer(base, reference.slice(5))
      : this.entries.get(referenceKey(alias, reference, this.major)!);
  }

  private importer(base: string, target: string): string | undefined {
    // A member may publish from a directory below its own, like `packages/a/build`. The root never matches that way.
    for (let path = normalize(base + '/' + target); path !== undefined; path = parentOf(path)) {
      const found = this.importers.get(path);
      if (found !== undefined) return found;
    }
    return undefined;
  }
}

function parentOf(path: string): string | undefined {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? undefined : path.slice(0, slash);
}

/** A root takes its name from its manifest; an unnamed root is identified by its importer path. */
function rootPackage(input: LockInput, { path, line, endLine }: Importer): Omit<LockPackage, 'id' | 'groups' | 'direct'> & { node: Node } {
  const { name, version } = manifestOf(input, path);
  const named = { name: name ?? path, ...(version === undefined ? {} : { version }) };
  return { ...named, source: 'path' as const, line, endLine, node: { ...named, qualifier: ['importer', path], fallback: ['importer', path] } };
}

function entryNode({ name, version, peers, key }: Entry): Node {
  return { name, version, qualifier: peers === '' ? undefined : ['peers', peers], fallback: ['key', key] };
}

export function readPnpm(input: LockInput): LockGraph {
  const lock = readPnpmLock(input.text);
  const importers = lock.importers ?? [];
  const entries = [...lock.entries.values()];
  const rootPackages = importers.map(importer => rootPackage(input, importer));
  const ids = assignIds([...rootPackages.map(({ node }) => node), ...entries.map(entryNode)]);
  const rootIds = ids.slice(0, importers.length);
  const entryIds = ids.slice(importers.length);
  const resolver = new Resolver(lock.major, new Map(entries.map(({ key }, index) => [key, entryIds[index]!])),
    new Map(importers.map(({ path }, index) => [path, rootIds[index]!])));
  importers.forEach((importer, index) => resolver.record(rootIds[index]!, importer.path, importer.references));
  entries.forEach((entry, index) => resolver.record(entryIds[index]!, '.', entry.references));
  const direct = new Set(rootIds.flatMap(id => resolver.links.get(id)!.map(({ to }) => to)));
  const known = lock.importers !== undefined;
  const absent = known ? false : 'unknown';
  const groups = npmGroups(rootIds, resolver.links);
  const packages: LockPackage[] = [
    ...rootPackages.map(({ node: _, ...root }, index): LockPackage => {
      const id = rootIds[index]!;
      return { id, ...root, groups: [], direct: direct.has(id) };
    }),
    ...entries.map((entry, index): LockPackage => {
      const id = entryIds[index]!;
      const { name, version, source, integrity, tarball, revision, line, endLine } = entry;
      return { id, name, ...(version === undefined ? {} : { version }), source,
        ...(input.detectPublicRegistry && source === 'registry' && registryHost(tarball, 'registry.npmjs.org')
          ? { publicRegistry: true as const } : {}),
        ...((source === 'registry' || source === 'url') && configuredMirror(tarball, input.registryMirrors?.npm) ? { mirrorRegistry: true as const } : {}),
        ...(input.recordLocalPackageEvidence && revision !== undefined ? { sourceRevision: revision } : {}),
        ...(integrity === undefined ? {} : { integrity }),
        // pnpm 5 and 6 record dev and optional on every package; later lockfiles leave them to the graph.
        groups: known ? groups(id, entry.flags) ?? [] : [], direct: direct.has(id) || absent, line, endLine };
    }),
  ];
  const losses: Loss[] = [];
  if (resolver.unresolved) losses.push('edges');
  if (!known) losses.push('roots', 'direct', 'groups');
  if (packages.length) losses.push('licenses');
  return { format: 'pnpm', ecosystem: 'npm', packages, edges: resolver.edges, roots: rootIds, losses };
}
