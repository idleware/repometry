// npm-ecosystem helpers shared by the JavaScript readers: package URLs, package names and npm's dependency groups.

export type Qualifier = readonly [key: string, value: string];

/**
 * Package URL for an npm package. The scope is the namespace and its `@` is encoded (`pkg:npm/%40scope/name@1.0.0`);
 * a `/` in the rest of the name is encoded too. Qualifiers are sorted by key, as purl requires.
 */
export function npmPurl(name: string, version?: string, qualifiers: readonly Qualifier[] = []): string {
  return 'pkg:npm/' + scopedPath(name) + versionPart(version, qualifiers);
}

/** Package URL for a JSR package: the scope is the namespace and the name is the name. */
export function jsrPurl(name: string, version?: string): string {
  return 'pkg:jsr/' + scopedPath(name) + versionPart(version);
}

function scopedPath(name: string): string {
  const scoped = /^@([^/]+)\/(.+)$/.exec(name);
  return scoped === null ? encodeURIComponent(name) : '%40' + encodeURIComponent(scoped[1]!) + '/' + encodeURIComponent(scoped[2]!);
}

function versionPart(version?: string, qualifiers: readonly Qualifier[] = []): string {
  const query = [...qualifiers].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([key, value]) => key + '=' + encodeURIComponent(value)).join('&');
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

/** `dev` and `optional` as a lockfile records them on a package, instead of deriving them from the graph. */
export interface RecordedFlags {
  readonly dev: boolean;
  readonly optional: boolean;
}

/**
 * npm's dependency groups from every path that starts at a root and does not pass through another root: `dev` when
 * every path passes a dev edge, `optional` when every path passes an optional edge, `devOptional` when every path
 * passes one of them but neither alone, `peer` when every path passes a peer edge. A package reachable through plain
 * edges has no group. The lookup answers `undefined` for a root or a package no root reaches, unless the lockfile
 * recorded its flags: recorded `dev` and `optional` replace the derived ones, and `devOptional` is then never derived.
 */
export function npmGroups(roots: Iterable<string>, adjacency: ReadonlyMap<string, readonly KindEdge[]>):
  (node: string, recorded?: RecordedFlags) => readonly string[] | undefined {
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
  return (node, recorded) => {
    const masks = starts.has(node) ? undefined : seen.get(node);
    if (masks === undefined && recorded === undefined) return undefined;
    const every = (bits: number): boolean => masks !== undefined
      && [0, 1, 2, 3, 4, 5, 6, 7].every(mask => !(masks & 1 << mask) || (mask & bits) !== 0);
    const isDev = recorded ? recorded.dev : every(dev);
    const isOptional = recorded ? recorded.optional : every(optional);
    return [
      ...isDev ? ['dev'] : [],
      ...isOptional ? ['optional'] : [],
      ...!recorded && !isDev && !isOptional && every(dev | optional) ? ['devOptional'] : [],
      ...every(peer) ? ['peer'] : [],
    ];
  };
}
