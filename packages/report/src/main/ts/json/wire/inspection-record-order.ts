import type { FindingRun, RunLink } from './inspection-record-format.js';

/** Files each row under its path and links the runs; returns the position of the first run, or null for no rows. */
export function linkRuns<T>(rows: readonly (readonly [number, T])[], list: (position: number) => T[],
  links: (position: number) => RunLink[]): number | null {
  const runs: FindingRun[] = [];
  for (const [position, row] of rows) {
    list(position).push(row);
    const last = runs.at(-1);
    if (last?.[0] === position) last[1]++;
    else runs.push([position, 1]);
  }
  runs.forEach(([position, count], index) => {
    const next = runs[index + 1];
    links(position).push(next === undefined ? [count] : [count, next[0]]);
  });
  return runs[0]?.[0] ?? null;
}

export function legacyRows<T, Result>(value: unknown, groups: ReadonlyMap<number, readonly T[]>,
  restore: (position: number, row: T) => Result): Result[] {
  if (!Array.isArray(value)) throw new Error('Invalid inspection finding order');
  const offsets = new Map<number, number>();
  const result: Result[] = [];
  for (const run of value) {
    if (!Array.isArray(run) || run.length !== 2) throw new Error('Invalid inspection finding run');
    const [position, count] = run as FindingRun;
    const rows = groups.get(position);
    const start = offsets.get(position) ?? 0;
    if (rows === undefined || !Number.isSafeInteger(count) || count < 1 || start + count > rows.length) {
      throw new Error('Invalid inspection finding range');
    }
    for (const row of rows.slice(start, start + count)) result.push(restore(position, row));
    offsets.set(position, start + count);
  }
  if ([...groups].some(([position, rows]) => offsets.get(position) !== rows.length)) throw new Error('Incomplete inspection finding order');
  return result;
}

/**
 * Follows the runs from the first one. A path's runs are taken in their order, so the walk visits each run at most
 * once and ends; every row and every run must lie on it.
 */
export function linkedRows<T>(head: unknown, groups: ReadonlyMap<number, readonly T[]>, links: ReadonlyMap<number, unknown>): [number, T][] {
  const result: [number, T][] = [];
  const visits = new Map<number, number>();
  const offsets = new Map<number, number>();
  let position = head;
  while (position !== null) {
    if (typeof position !== 'number' || !Number.isSafeInteger(position)) throw new Error('Invalid inspection run reference');
    const visit = visits.get(position) ?? 0;
    const link = readLink(links.get(position), visit);
    const rows = groups.get(position);
    const start = offsets.get(position) ?? 0;
    if (rows === undefined) throw new Error('Invalid inspection run range');
    const count = runLength(link[0], start, rows.length);
    for (let index = start; index < start + count; index++) result.push([position, rows[index]!]);
    offsets.set(position, start + count);
    visits.set(position, visit + 1);
    position = link.length === 2 ? link[1] : null;
    if (position === null && link.length === 2) throw new Error('Invalid inspection run reference');
  }
  assertComplete(groups, links, offsets, visits);
  return result;
}

function readLink(runs: unknown, visit: number): readonly unknown[] {
  const link: unknown = Array.isArray(runs) ? runs[visit] : undefined;
  if (!Array.isArray(link) || (link.length !== 1 && link.length !== 2)) throw new Error('Invalid inspection run');
  return link;
}

function runLength(count: unknown, start: number, length: number): number {
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1 || start + count > length) {
    throw new Error('Invalid inspection run range');
  }
  return count;
}

function assertComplete<T>(groups: ReadonlyMap<number, readonly T[]>, links: ReadonlyMap<number, unknown>,
  offsets: ReadonlyMap<number, number>, visits: ReadonlyMap<number, number>): void {
  for (const [key, rows] of groups) {
    if (offsets.get(key) !== rows.length) throw new Error('Incomplete inspection run chain');
  }
  for (const [key, runs] of links) {
    if (!Array.isArray(runs) || visits.get(key) !== runs.length) throw new Error('Incomplete inspection run chain');
  }
}
