import { isRecord } from '@repometry/core/internal/model/plugin-data.js';

interface Version {
  readonly core: readonly string[];
  readonly pre: readonly string[];
}

const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** A semantic version; build metadata such as Go's `+incompatible` does not take part in precedence. */
export function parseVersion(value: string): Version | undefined {
  const match = semver.exec(value);
  if (match === null) return undefined;
  const pre = match[4]?.split('.') ?? [];
  return pre.some(part => /^0\d+$/.test(part)) ? undefined : { core: match.slice(1, 4) as string[], pre };
}

function compareNumbers(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

function compareIdentifiers(a: string, b: string): number {
  const numeric = /^\d+$/;
  if (numeric.test(a) && numeric.test(b)) return compareNumbers(a, b);
  if (numeric.test(a) !== numeric.test(b)) return numeric.test(a) ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareVersions(a: Version, b: Version): number {
  for (let index = 0; index < 3; index++) {
    const order = compareNumbers(a.core[index]!, b.core[index]!);
    if (order !== 0) return order;
  }
  if (a.pre.length === 0 || b.pre.length === 0) return b.pre.length - a.pre.length;
  for (let index = 0; index < Math.min(a.pre.length, b.pre.length); index++) {
    const order = compareIdentifiers(a.pre[index]!, b.pre[index]!);
    if (order !== 0) return order;
  }
  return a.pre.length - b.pre.length;
}

type Event = { readonly kind: 'introduced' | 'fixed' | 'last_affected' | 'limit'; readonly at: Version | 'zero' | 'any' };

function events(value: unknown): Event[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list: Event[] = [];
  for (const event of value) {
    if (!isRecord(event)) return undefined;
    for (const kind of ['introduced', 'fixed', 'last_affected', 'limit'] as const) {
      const bound = event[kind];
      if (bound === undefined) continue;
      if (typeof bound !== 'string') return undefined;
      const at = kind === 'introduced' && bound === '0' ? 'zero' : kind === 'limit' && bound === '*' ? 'any' : parseVersion(bound);
      if (at === undefined) return undefined;
      list.push({ kind, at });
    }
  }
  return list;
}

function rank({ at }: Event): number {
  return at === 'zero' ? -1 : at === 'any' ? 1 : 0;
}

function order(a: Event, b: Event): number {
  return rank(a) - rank(b) || (typeof a.at === 'object' && typeof b.at === 'object' ? compareVersions(a.at, b.at) : 0);
}

/** Walks one range's events as the OSV schema defines; undefined when a bound is not a semantic version. */
function inRange(version: Version, value: unknown): boolean | undefined {
  const list = events(value)?.sort(order);
  if (list === undefined) return undefined;
  let affected = false;
  const limits: number[] = [];
  for (const { kind, at } of list) {
    const relation = at === 'zero' ? 1 : at === 'any' ? -1 : compareVersions(version, at);
    if (kind === 'introduced' && relation >= 0) affected = true;
    else if (kind === 'fixed' && relation >= 0) affected = false;
    else if (kind === 'last_affected' && relation > 0) affected = false;
    else if (kind === 'limit') limits.push(relation);
  }
  return affected && (limits.length === 0 || limits.some(relation => relation < 0));
}

/**
 * Whether an OSV `affected` row covers a Go module version, given without its leading `v`. Undefined when the row
 * cannot decide: no ranges or versions, an unknown range type, or a bound that is not a semantic version.
 */
export function affects(row: Record<string, unknown>, version: string): boolean | undefined {
  const parsed = parseVersion(version);
  const versions: unknown[] | undefined = Array.isArray(row.versions) ? row.versions : row.versions === undefined ? [] : undefined;
  const ranges: unknown[] | undefined = Array.isArray(row.ranges) ? row.ranges : row.ranges === undefined ? [] : undefined;
  if (parsed === undefined || versions === undefined || ranges === undefined) return undefined;
  if (versions.includes(version)) return true;
  if (ranges.length === 0) return versions.length > 0 ? false : undefined;
  let decided = true;
  for (const range of ranges) {
    if (!isRecord(range) || (range.type !== 'SEMVER' && range.type !== 'ECOSYSTEM')) return undefined;
    const result = inRange(parsed, range.events);
    if (result === true) return true;
    if (result === undefined) decided = false;
  }
  return decided ? false : undefined;
}
