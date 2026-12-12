import { isRecord } from '@repometry/core/internal/inputs.js';
import { compareVersions, parseVersion } from './semver.js';
import type { Version } from './semver.js';

type Event = { readonly kind: 'introduced' | 'fixed' | 'last_affected' | 'limit'; readonly at: Version | 'zero' | 'any' };

const eventKinds = ['introduced', 'fixed', 'last_affected', 'limit'] as const;

function events(value: unknown): Event[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list: Event[] = [];
  for (const event of value) {
    if (!isRecord(event)) return undefined;
    for (const kind of eventKinds) {
      const bound = event[kind];
      if (bound === undefined) continue;
      const at = eventBound(kind, bound);
      if (at === undefined) return undefined;
      list.push({ kind, at });
    }
  }
  return list;
}

function eventBound(kind: Event['kind'], bound: unknown): Event['at'] | undefined {
  if (typeof bound !== 'string') return undefined;
  if (kind === 'introduced' && bound === '0') return 'zero';
  if (kind === 'limit' && bound === '*') return 'any';
  return parseVersion(bound);
}

function rank({ at }: Event): number {
  return at === 'zero' ? -1 : at === 'any' ? 1 : 0;
}

function order(a: Event, b: Event): number {
  return rank(a) - rank(b) || (typeof a.at === 'object' && typeof b.at === 'object' ? compareVersions(a.at, b.at) : 0);
}

/** Whether a version is affected after one introduced, fixed or last_affected event, given its relation to the bound. */
function affectedAfter(affected: boolean, kind: Event['kind'], relation: number): boolean {
  if (kind === 'introduced') return relation >= 0 || affected;
  if (kind === 'fixed') return relation < 0 && affected;
  return kind === 'last_affected' ? relation <= 0 && affected : affected;
}

/** The sign of version minus bound: every version is above zero and below any. */
function relationTo(version: Version, at: Event['at']): number {
  if (at === 'zero') return 1;
  return at === 'any' ? -1 : compareVersions(version, at);
}

/** Walks one range's events as the OSV schema defines; undefined when a bound is not a semantic version. */
function inRange(version: Version, value: unknown): boolean | undefined {
  const list = events(value)?.sort(order);
  if (list === undefined) return undefined;
  let affected = false;
  const limits: number[] = [];
  for (const { kind, at } of list) {
    const relation = relationTo(version, at);
    if (kind === 'limit') limits.push(relation);
    else affected = affectedAfter(affected, kind, relation);
  }
  return affected && (limits.length === 0 || limits.some(relation => relation < 0));
}

/** An array as given, an empty one when absent, and undefined for any other value. */
function listOrEmpty(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : value === undefined ? [] : undefined;
}

/**
 * Whether an OSV `affected` row covers a Go module version, given without its leading `v`. Undefined when the row
 * cannot decide: no ranges or versions, an unknown range type, or a bound that is not a semantic version.
 */
export function affects(row: Record<string, unknown>, version: string): boolean | undefined {
  const parsed = parseVersion(version);
  const versions = listOrEmpty(row.versions);
  const ranges = listOrEmpty(row.ranges);
  if (parsed === undefined || versions === undefined || ranges === undefined) return undefined;
  if (versions.includes(version)) return true;
  if (ranges.length === 0) return versions.length > 0 ? false : undefined;
  return rangesAffect(parsed, ranges);
}

function rangesAffect(version: Version, ranges: readonly unknown[]): boolean | undefined {
  let decided = true;
  for (const range of ranges) {
    if (!isKnownRange(range)) return undefined;
    const result = inRange(version, range.events);
    if (result === true) return true;
    if (result === undefined) decided = false;
  }
  return decided ? false : undefined;
}

function isKnownRange(range: unknown): range is Record<string, unknown> {
  return isRecord(range) && (range.type === 'SEMVER' || range.type === 'ECOSYSTEM');
}
