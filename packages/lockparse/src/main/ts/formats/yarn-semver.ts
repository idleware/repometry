/** Just enough of npm's semver ranges to tell which locked version a range can bind. */
import { compare, comparators, parseVersion } from './yarn-semver-version.js';
import type { Comparator, Version } from './yarn-semver-version.js';

/** Parse `a || b`, space-joined comparator sets and hyphen ranges; undefined when it is not a range. */
export function parseRange(text: string): readonly (readonly Comparator[])[] | undefined {
  if (text.length > 1024) return undefined;
  const sets: Comparator[][] = [];
  for (const raw of text.trim().split(/\s*\|\|\s*/)) {
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(raw);
    const tokens = hyphen ? ['>=' + hyphen[1], '<=' + hyphen[2]] : raw.replace(/([<>]=?|=|~>?|\^)\s+/g, '$1').split(/\s+/);
    const set: Comparator[] = [];
    for (const token of tokens) {
      const parsed = comparators(token);
      if (parsed === undefined) return undefined;
      set.push(...parsed);
    }
    sets.push(set);
  }
  return sets;
}

function passes(candidate: Version, { operator, version: bound }: Comparator): boolean {
  const order = compare(candidate, bound);
  return operator === '<' ? order < 0 : operator === '<=' ? order <= 0 : operator === '>' ? order > 0
    : operator === '>=' ? order >= 0 : order === 0;
}

export function satisfies(text: string, range: readonly (readonly Comparator[])[]): boolean {
  const candidate = parseVersion(text);
  if (candidate === undefined) return false;
  return range.some(set => set.every(comparator => passes(candidate, comparator))
    && (!candidate.prerelease.length || set.some(({ version: bound }) => bound.prerelease.length > 0
      && bound.parts.every((part, index) => part === candidate.parts[index]))));
}

/**
 * Bind a range that missed every exact lookup: the only locked version of the name that satisfies it,
 * or the only locked version at all for a dist-tag or catalog reference. Never a guess between several.
 */
export function uniqueMatch(range: string, candidates: readonly { readonly index: number; readonly version?: string }[]):
  number | undefined {
  const plain = range.startsWith('npm:') ? range.slice(4) : range;
  const parsed = parseRange(plain);
  const tag = /^(?:catalog:.*|[A-Za-z][\w.-]*)$/.test(plain);
  if (parsed === undefined && !tag) return undefined;
  const matches = parsed === undefined ? candidates
    : candidates.filter(({ version: locked }) => locked !== undefined && satisfies(locked, parsed));
  return matches.length === 1 ? matches[0]!.index : undefined;
}

/** Read the target of a `resolutions` key such as `lodash`, `**\/lodash`, `parent/@scope/child@^1`. */
export function overrideTarget(key: string): { readonly name: string; readonly range?: string } | undefined {
  const parts = key.split('/');
  let last = '';
  for (let index = 0; index < parts.length; index++) {
    last = parts[index]!.startsWith('@') && index + 1 < parts.length ? parts[index] + '/' + parts[++index] : parts[index]!;
  }
  const at = last.indexOf('@', last.startsWith('@') ? 1 : 0);
  const name = at > 0 ? last.slice(0, at) : last;
  if (name === '' || name === '**') return undefined;
  return at > 0 ? { name, range: last.slice(at + 1) } : { name };
}
