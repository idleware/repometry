import { dev, npmGroups, npmPurl, optional, splitNameAt } from './js-package.js';
import type { KindEdge, Qualifier } from './js-package.js';
import type { LockEdge, LockGraph, LockPackage, Loss, PackageSource } from '../model.js';

export type EdgeKind = 'prod' | 'dev' | 'optional';
/** An entry index, or the id of a root that has no lockfile entry. */
export type Node = number | string;

export interface Entry {
  readonly name: string;
  readonly version?: string;
  readonly source: PackageSource;
  readonly qualifiers: readonly Qualifier[];
  /** What the lockfile resolved the entry to; entries with equal identity describe one package. */
  readonly identity: string;
  /** Qualifier that tells apart entries whose ids collide but whose identities differ. */
  readonly fallback: Qualifier;
  readonly integrity?: string;
  readonly publicRegistry?: true;
  readonly mirrorRegistry?: true;
  readonly registryOrigin?: LockPackage['registryOrigin'];
  readonly line: number;
  readonly endLine: number;
}

export interface Link {
  readonly from: Node;
  readonly to: Node;
  readonly kind: EdgeKind;
}

export interface YarnDraft {
  readonly entries: readonly Entry[];
  readonly links: readonly Link[];
  readonly roots: readonly Node[];
  /** The roots and what they depend on are known. */
  readonly rootsKnown: boolean;
  /** Whether root edges carry a dev/production split. */
  readonly groupsKnown: 'none' | 'partial' | 'full';
  /** A required reference did not resolve to a locked package. */
  readonly unresolved: boolean;
}

/** Split `name@range` or `name@reference`. Yarn rejects a malformed scope: empty, holding an `@`, or with no name after it. */
export function splitDescriptor(descriptor: string): { readonly name: string; readonly range: string } | undefined {
  const { name, rest } = splitNameAt(descriptor);
  return rest === undefined || name.startsWith('@') && !/^@[^@/]+\/[^]*[^/]$/.test(name) ? undefined : { name, range: rest };
}

const strength = ['sha512', 'sha384', 'sha256', 'sha1'];

/** Convert the strongest hash of a Subresource Integrity string to `algorithm:hex`. */
export function sriIntegrity(value: string): string | undefined {
  let best: { readonly rank: number; readonly digest: string } | undefined;
  for (const part of value.trim().split(/\s+/)) {
    const match = /^(sha1|sha256|sha384|sha512)-([A-Za-z0-9+/]+={0,2})$/.exec(part);
    if (match === null) continue;
    const rank = strength.indexOf(match[1]!);
    const digest = Buffer.from(match[2]!, 'base64').toString('hex');
    if (digest.length === 0 || (best !== undefined && best.rank <= rank)) continue;
    best = { rank, digest: match[1] + ':' + digest };
  }
  return best?.digest;
}

const kinds: Record<EdgeKind, number> = { prod: 0, dev, optional };

/** Give every entry a package URL; merge entries that resolve to the same package. */
function assignIds(entries: readonly Entry[]): readonly string[] {
  const byBase = new Map<string, number[]>();
  entries.forEach((entry, index) => {
    const id = npmPurl(entry.name, entry.version, entry.qualifiers);
    const group = byBase.get(id) ?? [];
    group.push(index);
    byBase.set(id, group);
  });
  const ids: string[] = [];
  for (const [id, group] of byBase) {
    const identities = new Set(group.map(index => entries[index]!.identity));
    for (const index of group) {
      const entry = entries[index]!;
      ids[index] = identities.size === 1 ? id : npmPurl(entry.name, entry.version, [...entry.qualifiers, entry.fallback]);
    }
  }
  return ids;
}

export function finishGraph(draft: YarnDraft): LockGraph {
  const ids = assignIds(draft.entries);
  const idOf = (node: Node): string => typeof node === 'number' ? ids[node]! : node;
  const roots = [...new Set(draft.roots.map(idOf))];
  const rootSet = new Set(roots);
  const edges: LockEdge[] = [];
  const seenEdges = new Set<string>();
  const adjacency = new Map<string, KindEdge[]>();
  const direct = new Set<string>();
  for (const { from, to, kind } of draft.links) {
    const source = idOf(from);
    const target = idOf(to);
    if (source === target) continue;
    const targets = adjacency.get(source) ?? [];
    targets.push({ to: target, kind: kinds[kind] });
    adjacency.set(source, targets);
    if (rootSet.has(source)) direct.add(target);
    const key = source + '\0' + target;
    if (seenEdges.has(key)) continue;
    seenEdges.add(key);
    edges.push({ from: source, to: target });
  }
  const groups = draft.groupsKnown === 'none' ? () => [] : npmGroups(roots, adjacency);
  let unclassified = draft.groupsKnown !== 'full';
  const packages: LockPackage[] = [];
  const seenPackages = new Set<string>();
  draft.entries.forEach(({ name, version, source, integrity, publicRegistry, mirrorRegistry, registryOrigin, line, endLine }, index) => {
    const id = ids[index]!;
    if (seenPackages.has(id)) return;
    seenPackages.add(id);
    const recorded = rootSet.has(id) ? [] : groups(id);
    if (recorded === undefined) unclassified = true;
    packages.push({ id, name, ...(version === undefined ? {} : { version }), source, groups: recorded ?? [],
      direct: direct.has(id) ? true : draft.rootsKnown ? false : 'unknown', line, endLine,
      ...(integrity === undefined ? {} : { integrity }), ...(publicRegistry ? { publicRegistry } : {}),
      ...(mirrorRegistry ? { mirrorRegistry } : {}), ...(registryOrigin === undefined ? {} : { registryOrigin }) });
  });
  const losses: Loss[] = [];
  if (draft.unresolved) losses.push('edges');
  if (!draft.rootsKnown) losses.push('roots', 'direct');
  if (unclassified && packages.some(row => !rootSet.has(row.id))) losses.push('groups');
  if (packages.length) losses.push('licenses');
  return { format: 'yarn', ecosystem: 'npm', packages, edges, roots, losses };
}
