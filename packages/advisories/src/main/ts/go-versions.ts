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
  switch (kind) {
    case 'introduced': return relation >= 0 || affected;
    case 'fixed': return relation < 0 && affected;
    case 'last_affected': return relation <= 0 && affected;
    case 'limit': return affected;
  }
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
  let limited = false;
  let belowLimit = false;
  for (const { kind, at } of list) {
    const relation = relationTo(version, at);
    if (kind === 'limit') {
      limited = true;
      belowLimit ||= relation < 0;
    } else affected = affectedAfter(affected, kind, relation);
  }
  return affected && (!limited || belowLimit);
}

function optionalList(value: unknown): value is readonly unknown[] | undefined {
  return value === undefined || Array.isArray(value);
}

/**
 * Whether an OSV `affected` row covers a Go module version, given without its leading `v`. Undefined when the row
 * cannot decide: no ranges or versions, an unknown range type, or a bound that is not a semantic version.
 */
export function affects(row: Record<string, unknown>, version: string): boolean | undefined {
  const parsed = parseVersion(version);
  const { versions, ranges } = row;
  if (parsed === undefined || !optionalList(versions) || !optionalList(ranges)) return undefined;
  if (versions?.includes(version)) return true;
  if (ranges?.length) return rangesAffect(parsed, ranges);
  return versions?.length ? false : undefined;
}

function rangesAffect(version: Version, ranges: readonly unknown[]): boolean | undefined {
  let decided = true;
  for (const range of ranges) {
    if (!isKnownRange(range)) return undefined;
    switch (inRange(version, range.events)) {
      case true: return true;
      case undefined: decided = false; break;
    }
  }
  return decided ? false : undefined;
}

function isKnownRange(range: unknown): range is Record<string, unknown> {
  return isRecord(range) && (range.type === 'SEMVER' || range.type === 'ECOSYSTEM');
}
