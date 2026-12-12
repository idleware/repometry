/** Versions and the comparators one npm semver token stands for. */

export interface Version {
  readonly parts: readonly [number, number, number];
  readonly prerelease: readonly string[];
}

type Operator = '<' | '<=' | '>' | '>=' | '=';

export interface Comparator {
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

export function compare(left: Version, right: Version): number {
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

/** A partial version such as `1`, `1.2` or `1.2.3-rc.1`, with the versions its operators bound. */
interface Bounds {
  readonly major: number;
  readonly minor?: number;
  readonly patch?: number;
  readonly low: Version;
  readonly nextMinor: Version;
  readonly nextMajor: Version;
  /** The first version past a partial; undefined for a full version. */
  readonly upper?: Version;
}

const range = (low: Version, high: Version): Comparator[] => [{ operator: '>=', version: low }, { operator: '<', version: high }];
const exact = ({ low, upper }: Bounds): Comparator[] => upper === undefined ? [{ operator: '=', version: low }] : range(low, upper);
const tilde = ({ minor, low, nextMinor, nextMajor }: Bounds): Comparator[] => range(low, minor === undefined ? nextMajor : nextMinor);

function caret({ major, minor, patch, low, nextMinor, nextMajor }: Bounds): Comparator[] {
  if (major > 0 || minor === undefined) return range(low, nextMajor);
  if (minor > 0 || patch === undefined) return range(low, nextMinor);
  return range(low, version(0, 0, patch + 1, ['0']));
}

/** The plain comparators of each operator the partial pattern admits. */
const desugar: Readonly<Record<string, (bounds: Bounds) => Comparator[]>> = {
  '': exact,
  '=': exact,
  '~': tilde,
  '~>': tilde,
  '^': caret,
  '>=': ({ low }) => [{ operator: '>=', version: low }],
  '<': ({ major, minor, low, upper }) => [{ operator: '<', version: upper === undefined ? low : version(major, minor ?? 0, 0, ['0']) }],
  '>': ({ low, upper }) => upper === undefined ? [{ operator: '>', version: low }] : [{ operator: '>=', version: upper }],
  '<=': ({ low, upper }) => upper === undefined ? [{ operator: '<=', version: low }] : [{ operator: '<', version: upper }],
};

const wild = (value: string | undefined): boolean => value === undefined || /^[xX*]$/.test(value);

/** Desugar one comparator token (`^1.2`, `~1`, `>=1.2.0`, `1.x`) into plain comparators. */
export function comparators(token: string): Comparator[] | undefined {
  if (token === '*' || token === 'x' || token === 'X' || token === '') return [];
  const match = partialPattern.exec(token);
  if (match === null) return undefined;
  const operator = match[1] ?? '';
  if (wild(match[2])) return operator === '<' || operator === '>' ? [{ operator: '<', version: version(0, 0, 0, ['0']) }] : [];
  const major = Number(match[2]);
  const minor = wild(match[3]) ? undefined : Number(match[3]);
  const patch = minor === undefined || wild(match[4]) ? undefined : Number(match[4]);
  const low = version(major, minor ?? 0, patch ?? 0, patch === undefined ? [] : match[5]?.split('.') ?? []);
  const nextMinor = version(major, (minor ?? 0) + 1, 0, ['0']);
  const nextMajor = version(major + 1, 0, 0, ['0']);
  const upper = minor === undefined ? nextMajor : patch === undefined ? nextMinor : undefined;
  return desugar[operator]?.({ major, minor, patch, low, nextMinor, nextMajor, upper });
}
