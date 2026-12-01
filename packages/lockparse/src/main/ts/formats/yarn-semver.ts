/** Just enough of npm's semver ranges to tell which locked version a range can bind. */

interface Version {
  readonly parts: readonly [number, number, number];
  readonly prerelease: readonly string[];
}

type Operator = '<' | '<=' | '>' | '>=' | '=';

interface Comparator {
  readonly operator: Operator;
  readonly version: Version;
}

const versionPattern = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const partialPattern = /^(\^|~>?|[<>]=?|=)?\s*v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseVersion(text: string): Version | undefined {
  const match = versionPattern.exec(text.trim());
  if (match === null) return undefined;
  return { parts: [Number(match[1]), Number(match[2]), Number(match[3])], prerelease: match[4]?.split('.') ?? [] };
}

function compareIdentifiers(left: string, right: string): number {
  const numeric = /^\d+$/;
  if (numeric.test(left) && numeric.test(right)) return Number(left) - Number(right);
  if (numeric.test(left)) return -1;
  if (numeric.test(right)) return 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

function compare(left: Version, right: Version): number {
  for (let index = 0; index < 3; index++) {
    const delta = left.parts[index]! - right.parts[index]!;
    if (delta !== 0) return delta;
  }
  if (!left.prerelease.length || !right.prerelease.length) return right.prerelease.length - left.prerelease.length;
  for (let index = 0; index < Math.max(left.prerelease.length, right.prerelease.length); index++) {
    if (left.prerelease[index] === undefined) return -1;
    if (right.prerelease[index] === undefined) return 1;
    const delta = compareIdentifiers(left.prerelease[index]!, right.prerelease[index]!);
    if (delta !== 0) return delta;
  }
  return 0;
}

const version = (major: number, minor: number, patch: number, prerelease: readonly string[] = []): Version =>
  ({ parts: [major, minor, patch], prerelease });

/** Desugar one comparator token (`^1.2`, `~1`, `>=1.2.0`, `1.x`) into plain comparators. */
function comparators(token: string): Comparator[] | undefined {
  if (token === '*' || token === 'x' || token === 'X' || token === '') return [];
  const match = partialPattern.exec(token);
  if (match === null) return undefined;
  const operator = match[1] ?? '';
  const wild = (value: string | undefined) => value === undefined || /^[xX*]$/.test(value);
  if (wild(match[2])) return operator === '<' || operator === '>' ? [{ operator: '<', version: version(0, 0, 0, ['0']) }] : [];
  const major = Number(match[2]);
  const minor = wild(match[3]) ? undefined : Number(match[3]);
  const patch = minor === undefined || wild(match[4]) ? undefined : Number(match[4]);
  const prerelease = patch === undefined ? [] : match[5]?.split('.') ?? [];
  const low = version(major, minor ?? 0, patch ?? 0, prerelease);
  const nextMinor = version(major, (minor ?? 0) + 1, 0, ['0']);
  const nextMajor = version(major + 1, 0, 0, ['0']);
  const upperOfPartial = minor === undefined ? nextMajor : patch === undefined ? nextMinor : undefined;
  const range = (high: Version): Comparator[] => [{ operator: '>=', version: low }, { operator: '<', version: high }];
  switch (operator) {
    case '':
    case '=':
      return upperOfPartial === undefined ? [{ operator: '=', version: low }] : range(upperOfPartial);
    case '~':
    case '~>':
      return range(minor === undefined ? nextMajor : nextMinor);
    case '^':
      if (major > 0 || minor === undefined) return range(nextMajor);
      if (minor > 0 || patch === undefined) return range(nextMinor);
      return range(version(0, 0, patch + 1, ['0']));
    case '>=':
      return [{ operator: '>=', version: low }];
    case '<':
      return [{ operator: '<', version: upperOfPartial === undefined ? low : version(major, minor ?? 0, 0, ['0']) }];
    case '>':
      return upperOfPartial === undefined ? [{ operator: '>', version: low }] : [{ operator: '>=', version: upperOfPartial }];
    case '<=':
      return upperOfPartial === undefined ? [{ operator: '<=', version: low }] : [{ operator: '<', version: upperOfPartial }];
    default:
      return undefined;
  }
}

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
