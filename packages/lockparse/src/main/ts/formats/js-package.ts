/** Package URL for an npm package: the scope's `@` is encoded, as purl does (`pkg:npm/%40scope/name@1.0.0`). */
export function npmPurl(name: string, version?: string, qualifiers?: readonly (readonly [string, string])[]): string {
  return 'pkg:npm/' + scopedPath(name) + versionPart(version, qualifiers);
}

/** Package URL for a JSR package: the scope is the namespace and the name is the name. */
export function jsrPurl(name: string, version?: string): string {
  return 'pkg:jsr/' + scopedPath(name) + versionPart(version);
}

function scopedPath(name: string): string {
  return name.split('/').map(encodeURIComponent).join('/');
}

function versionPart(version?: string, qualifiers: readonly (readonly [string, string])[] = []): string {
  const query = qualifiers.map(([key, value]) => key + '=' + encodeURIComponent(value)).join('&');
  return (version === undefined ? '' : '@' + encodeURIComponent(version)) + (query ? '?' + query : '');
}

/** Split `name@rest`, where a scoped name keeps its leading `@`. */
export function splitNameAt(spec: string): { readonly name: string; readonly rest?: string } {
  const at = spec.indexOf('@', spec.startsWith('@') ? spec.indexOf('/') + 1 : 1);
  return at < 1 ? { name: spec } : { name: spec.slice(0, at), rest: spec.slice(at + 1) };
}

const packageName = /^(?:@[^\s/@]+\/)?[^\s/@][^\s/]*$/;

export function isPackageName(name: string): boolean {
  return name.length <= 512 && packageName.test(name);
}

/** Edge kinds as bits, so a path is the union of its edges' kinds. */
export const dev = 1;
export const optional = 2;
export const peer = 4;

export interface KindEdge {
  readonly to: string;
  readonly kind: number;
}

/**
 * npm's dependency flags from every path that starts at a root: `dev` when every path passes a dev edge, `optional`
 * when every path passes an optional edge, `devOptional` when every path passes one of them but neither alone, `peer`
 * when every path passes a peer edge. A package reachable through plain edges only has no group.
 */
export function npmGroups(roots: Iterable<string>, adjacency: ReadonlyMap<string, readonly KindEdge[]>): ReadonlyMap<string, readonly string[]> {
  const starts = new Set(roots);
  const seen = new Map<string, number>();
  const queue: [string, number][] = [];
  const visit = (node: string, mask: number): void => {
    const masks = seen.get(node) ?? 0;
    if (masks & (1 << mask)) return;
    seen.set(node, masks | 1 << mask);
    queue.push([node, mask]);
  };
  for (const root of starts) visit(root, 0);
  for (let index = 0; index < queue.length; index++) {
    const [node, mask] = queue[index]!;
    for (const { to, kind } of adjacency.get(node) ?? []) if (!starts.has(to)) visit(to, mask | kind);
  }
  const groups = new Map<string, readonly string[]>();
  for (const [node, masks] of seen) {
    if (starts.has(node) || masks & 1) continue;
    const every = (bits: number): boolean => [0, 1, 2, 3, 4, 5, 6, 7].every(mask => !(masks & 1 << mask) || (mask & bits) !== 0);
    const isDev = every(dev);
    const isOptional = every(optional);
    groups.set(node, [
      ...isDev ? ['dev'] : [],
      ...isOptional ? ['optional'] : [],
      ...!isDev && !isOptional && every(dev | optional) ? ['devOptional'] : [],
      ...every(peer) ? ['peer'] : [],
    ]);
  }
  return groups;
}
