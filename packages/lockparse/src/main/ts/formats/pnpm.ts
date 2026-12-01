import { readJson, isRecord } from '../json.js';
import { npmPurl, referenceKey, validName } from './pnpm-keys.js';
import type { PnpmMajor } from './pnpm-keys.js';
import { readPnpmLock } from './pnpm-lock.js';
import type { DependencyKind, Entry, Importer } from './pnpm-lock.js';
import { registryHost } from './public-registry.js';
import type { LockEdge, LockFormat, LockGraph, LockInput, LockPackage, Loss } from '../model.js';

export const pnpm: LockFormat = { id: 'pnpm', ecosystem: 'npm', files: ['pnpm-lock.yaml'],
  edges: true, direct: true, licenses: false, integrity: true };

interface Node {
  readonly base: string;
  readonly qualifier: readonly [string, string] | undefined;
  readonly fallback: readonly [string, string];
}

interface Link {
  readonly to: string;
  readonly kind: DependencyKind;
}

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
  const text = path === undefined || !input.manifests || !Object.hasOwn(input.manifests, path) ? undefined : input.manifests[path];
  if (text === undefined) return {};
  try {
    const manifest = readJson(text);
    if (!isRecord(manifest) || typeof manifest.name !== 'string' || !validName(manifest.name)) return {};
    return { name: manifest.name, ...(typeof manifest.version === 'string' && manifest.version ? { version: manifest.version } : {}) };
  } catch {
    return {};
  }
}

/** Package URLs; entries sharing a name and version are told apart by their peers, importer or lockfile key. */
function assignIds(nodes: readonly Node[]): string[] {
  const counts = new Map<string, number>();
  for (const { base } of nodes) counts.set(base, (counts.get(base) ?? 0) + 1);
  const first = nodes.map(({ base, qualifier }) => counts.get(base) === 1 || qualifier === undefined ? base : npmQualified(base, qualifier));
  const repeated = new Map<string, number>();
  for (const id of first) repeated.set(id, (repeated.get(id) ?? 0) + 1);
  const ids = first.map((id, index) => repeated.get(id) === 1 ? id : npmQualified(nodes[index]!.base, nodes[index]!.fallback));
  if (new Set(ids).size !== ids.length) throw new Error('Duplicate pnpm package identity');
  return ids;
}

function npmQualified(base: string, [key, value]: readonly [string, string]): string {
  return base + '?' + key + '=' + encodeURIComponent(value);
}

class Resolver {
  readonly edges: LockEdge[] = [];
  readonly links = new Map<string, Link[]>();
  unresolved = false;

  constructor(private readonly major: PnpmMajor, private readonly entries: ReadonlyMap<string, string>,
    private readonly importers: ReadonlyMap<string, string>) {}

  /** Links resolve against the importer's directory, or against the lockfile's directory inside packages. */
  record(from: string, base: string, references: Entry['references']): void {
    const links: Link[] = [];
    const seen = new Set<string>();
    for (const { alias, reference, kind } of references) {
      const to = reference.startsWith('link:') ? this.importer(base, reference.slice(5))
        : this.entries.get(referenceKey(alias, reference, this.major)!);
      if (to === undefined) {
        this.unresolved = true;
        continue;
      }
      if (to === from) continue;
      links.push({ to, kind });
      if (seen.has(to)) continue;
      seen.add(to);
      this.edges.push({ from, to });
    }
    this.links.set(from, links);
  }

  private importer(base: string, target: string): string | undefined {
    let path = normalize(base + '/' + target);
    if (path === undefined) return undefined;
    const exact = this.importers.get(path);
    // A member may publish from a directory below its own, like `packages/a/build`. The root never matches that way.
    while (exact === undefined && path.includes('/')) {
      path = path.slice(0, path.lastIndexOf('/'));
      const found = this.importers.get(path);
      if (found !== undefined) return found;
    }
    return exact;
  }
}

type Walk = { readonly seeds: ReadonlySet<DependencyKind>; readonly follow: ReadonlySet<DependencyKind> };

const walks = {
  production: { seeds: new Set(['prod', 'optional']), follow: new Set(['prod', 'optional', 'peer']) },
  required: { seeds: new Set(['prod', 'dev']), follow: new Set(['prod', 'peer']) },
  requiredProduction: { seeds: new Set(['prod']), follow: new Set(['prod', 'peer']) },
  nonPeer: { seeds: new Set(['prod', 'dev', 'optional']), follow: new Set(['prod', 'optional']) },
  any: { seeds: new Set(['prod', 'dev', 'optional']), follow: new Set(['prod', 'dev', 'optional', 'peer']) },
} satisfies Record<string, Walk>;

function reach(roots: readonly string[], links: ReadonlyMap<string, readonly Link[]>, rootIds: ReadonlySet<string>,
  { seeds, follow }: Walk): Set<string> {
  const seen = new Set<string>();
  const queue = roots.flatMap(root => (links.get(root) ?? []).filter(({ kind, to }) => seeds.has(kind) && !rootIds.has(to))
    .map(({ to }) => to));
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    for (const { to, kind } of links.get(id) ?? []) if (follow.has(kind) && !rootIds.has(to) && !seen.has(to)) queue.push(to);
  }
  return seen;
}

/** npm's package-lock.json vocabulary: dev, optional, devOptional and peer, derived from the paths that reach a package. */
function groupsOf(roots: readonly string[], links: ReadonlyMap<string, readonly Link[]>): (entry: Entry, id: string) => string[] {
  const rootIds = new Set(roots);
  const reached = Object.fromEntries(Object.entries(walks).map(([name, walk]) => [name, reach(roots, links, rootIds, walk)])) as
    Record<keyof typeof walks, Set<string>>;
  return ({ flags }, id) => {
    const reachable = reached.any.has(id);
    // pnpm 5 and 6 record dev and optional on every package; later lockfiles leave them to the graph.
    const dev = flags ? flags.dev : reachable && !reached.production.has(id);
    const optional = flags ? flags.optional : reachable && !reached.required.has(id);
    const groups: string[] = [];
    if (dev) groups.push('dev');
    if (!flags && reachable && !dev && !optional && !reached.requiredProduction.has(id)) groups.push('devOptional');
    if (optional) groups.push('optional');
    if (reachable && !reached.nonPeer.has(id)) groups.push('peer');
    return groups;
  };
}

/** A root takes its name from its manifest; an unnamed root is identified by its importer path. */
function rootPackage(input: LockInput, { path, line, endLine }: Importer): Omit<LockPackage, 'id' | 'groups' | 'direct'> & { node: Node } {
  const { name, version } = manifestOf(input, path);
  return { name: name ?? path, ...(version === undefined ? {} : { version }), source: 'path' as const, line, endLine,
    node: { base: name === undefined ? npmPurl(path) : npmPurl(name, version), qualifier: ['importer', path], fallback: ['importer', path] } };
}

function entryNode({ name, version, peers, key }: Entry): Node {
  return { base: npmPurl(name, version), qualifier: peers === '' ? undefined : ['peers', peers], fallback: ['key', key] };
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
  const groups = groupsOf(rootIds, resolver.links);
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
        ...(input.recordLocalPackageEvidence && revision !== undefined ? { sourceRevision: revision } : {}),
        ...(integrity === undefined ? {} : { integrity }),
        groups: known ? groups(entry, id) : [], direct: direct.has(id) ? true : known ? false : 'unknown', line, endLine };
    }),
  ];
  const losses: Loss[] = [];
  if (resolver.unresolved) losses.push('edges');
  if (!known) losses.push('roots', 'direct', 'groups');
  if (packages.length) losses.push('licenses');
  return { format: 'pnpm', ecosystem: 'npm', packages, edges: resolver.edges, roots: rootIds, losses };
}
