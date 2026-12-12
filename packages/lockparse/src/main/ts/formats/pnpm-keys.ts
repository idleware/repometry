// Dependency paths, the keys of pnpm's `packages` and `snapshots` sections, in each lockfile generation:
// v5 `/name/1.0.0_peer@2.0.0`, v6 `/name@1.0.0(peer@2.0.0)`, v9 `name@1.0.0(peer@2.0.0)`.

import { isPackageName, splitNameAt } from './js-package.js';

export type PnpmMajor = 5 | 6 | 9;

interface DepPath {
  readonly name: string;
  readonly version: string;
  /** The peer and patch suffix as written, without v5's leading underscore. */
  readonly peers: string;
}

export function lockfileMajor(value: unknown): PnpmMajor {
  const match = typeof value === 'string' ? /^([0-9]+)(?:\.[0-9]+)?(?:-inlineSpecifiers)?$/.exec(value) : null;
  const major = Number(match?.[1]);
  if (major === 5 || major === 6 || major === 9) return major;
  throw new Error('Unsupported pnpm lockfile version');
}

export function parseDepPath(key: string, major: PnpmMajor): DepPath | undefined {
  if (major === 9) return atPath(key);
  if (!key.startsWith('/')) return undefined;
  return major === 6 ? atPath(key.slice(1)) : slashPath(key.slice(1));
}

/** `name@version(peers)`, the v6 and v9 grammar. */
function atPath(key: string): DepPath | undefined {
  const { name, rest } = splitNameAt(key);
  if (rest === undefined) return undefined;
  const open = rest.indexOf('(');
  const version = open < 0 ? rest : rest.slice(0, open);
  return isPackageName(name) && version !== '' ? { name, version, peers: open < 0 ? '' : rest.slice(open) } : undefined;
}

/** `name/version_peers`, the v5 grammar. */
function slashPath(key: string): DepPath | undefined {
  const parts = key.split('/');
  const width = key.startsWith('@') ? 2 : 1;
  if (parts.length !== width + 1) return undefined;
  const name = parts.slice(0, width).join('/');
  const rest = parts[width]!;
  const underscore = rest.indexOf('_');
  const version = underscore < 0 ? rest : rest.slice(0, underscore);
  return isPackageName(name) && version !== '' ? { name, version, peers: underscore < 0 ? '' : rest.slice(underscore + 1) } : undefined;
}

/** The section key a dependency reference points to, as pnpm's own `refToRelative` builds it; undefined for links. */
export function referenceKey(alias: string, reference: string, major: PnpmMajor): string | undefined {
  if (reference.startsWith('link:')) return undefined;
  if (major === 9) return v9ReferenceKey(alias, reference);
  if (reference.startsWith('file:')) return reference;
  if (major === 5) return reference.includes('/') ? reference : '/' + alias + '/' + reference;
  const open = reference.indexOf('(');
  const bare = !reference.includes('/') || open >= 0 && reference.lastIndexOf('/', open) < 0;
  return bare ? '/' + alias + '@' + reference : reference;
}

/** A v9 reference is a key when it names its package before any protocol colon or peer suffix. */
function v9ReferenceKey(alias: string, reference: string): string {
  if (reference.startsWith('@')) return reference;
  const at = reference.indexOf('@');
  const colon = reference.indexOf(':');
  const open = reference.indexOf('(');
  const first = (colon < 0 || at < colon) && (open < 0 || at < open);
  return at >= 0 && first ? reference : alias + '@' + reference;
}

/** The `packages` key of a v9 snapshot: the snapshot key without its peer suffix. */
export function packageKey(key: string): string {
  const parsed = atPath(key);
  return parsed === undefined ? key : parsed.name + '@' + parsed.version;
}

/** A version usable in a package URL: registry versions, not URLs or local paths. */
export function plainVersion(version: string | undefined): string | undefined {
  return version !== undefined && version !== '' && !/[:/\s]/.test(version) ? version : undefined;
}
