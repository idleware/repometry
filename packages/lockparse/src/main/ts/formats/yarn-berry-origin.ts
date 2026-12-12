import { splitDescriptor } from './yarn-graph.js';
import type { Qualifier } from './js-package.js';
import type { PackageSource } from '../model.js';

export function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** The `::key=value&...` parameters Yarn appends to some references. */
export function parameters(reference: string): ReadonlyMap<string, string> {
  const start = reference.indexOf('::');
  const result = new Map<string, string>();
  if (start < 0) return result;
  for (const pair of reference.slice(start + 2).split('&')) {
    const equals = pair.indexOf('=');
    if (equals > 0) result.set(pair.slice(0, equals), decode(pair.slice(equals + 1)));
  }
  return result;
}

export function withoutParameters(text: string): string {
  const start = text.indexOf('::');
  return start < 0 ? text : text.slice(0, start);
}

const gitReference = /^(?:git\+|git:|ssh:|github:|gitlab:|bitbucket:)|#commit=|\.git(?:#|$)/;

export interface Origin {
  readonly source: PackageSource;
  readonly qualifiers: readonly Qualifier[];
  readonly base?: string;
}

/** Tell where a resolved Berry reference comes from and what keeps it apart from same-version packages. */
export function origin(name: string, reference: string, depth = 0): Origin {
  if (depth > 4) throw new Error('Nested Yarn reference is too deep');
  const locator = parameters(reference).get('locator');
  const scoped = (pairs: Qualifier[]): Qualifier[] => locator === undefined ? pairs : [...pairs, ['locator', locator]];
  const virtual = reference.startsWith('virtual:');
  if (!virtual && !reference.startsWith('patch:')) return plainOrigin(reference, scoped);
  const hash = reference.indexOf('#');
  if (hash < 0) throw new Error('Invalid Yarn reference ' + reference);
  if (virtual) {
    const inner = origin(name, reference.slice(hash + 1), depth + 1);
    return { source: inner.source, base: name + '@' + reference.slice(hash + 1),
      qualifiers: [...inner.qualifiers, ['virtual', reference.slice(8, hash)]] };
  }
  const base = decode(reference.slice(6, hash));
  const parts = splitDescriptor(base);
  if (parts === undefined) throw new Error('Invalid Yarn patch ' + reference);
  const inner = origin(parts.name, parts.range, depth + 1);
  const patch = parameters(reference).get('hash') ?? withoutParameters(reference.slice(hash + 1));
  return { source: inner.source, base, qualifiers: scoped([...inner.qualifiers, ['patch', patch]]) };
}

function plainOrigin(reference: string, scoped: (pairs: Qualifier[]) => Qualifier[]): Origin {
  if (reference.startsWith('npm:')) return { source: 'registry', qualifiers: [] };
  if (reference.startsWith('workspace:')) return { source: 'path', qualifiers: [] };
  if (/^(?:link|portal|file):/.test(reference)) {
    return { source: 'path', qualifiers: scoped([['path', withoutParameters(reference.slice(reference.indexOf(':') + 1))]]) };
  }
  if (gitReference.test(reference)) return { source: 'git', qualifiers: [['vcs_url', reference]] };
  if (/^https?:/.test(reference)) return { source: 'url', qualifiers: [['download_url', reference]] };
  return { source: 'unknown', qualifiers: scoped([['resolution', withoutParameters(reference)]]) };
}
