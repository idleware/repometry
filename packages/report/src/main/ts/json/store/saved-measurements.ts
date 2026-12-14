import { types } from 'node:util';
import type { Measurement } from '@repometry/core/internal/model/measurement.js';
import { summaryRows } from './measurement-summary.js';

export { measurementsForSummary } from './measurement-summary.js';

export interface MeasurementRun {
  readonly path: string | undefined;
  readonly start: number;
  readonly end: number;
  /** The same rows with the existing numeric path placeholder, including the brackets. */
  readonly packed?: string;
  readonly rows: readonly Measurement[];
  readonly summary: readonly Measurement[];
  readonly immutable?: boolean;
  readonly reused?: boolean;
}

export type PreviousRuns = ReadonlyMap<string, readonly MeasurementRun[]>;

/** A measurement has only scalar fields. Derive the stored and original bytes from the same serialization. */
export function saveMeasurementRuns(rows: readonly Measurement[], previous?: PreviousRuns) {
  if (!canSerialize(rows)) return undefined;
  const runs: MeasurementRun[] = [];
  const byPath = new Map<string, MeasurementRun[]>();
  let start = 0;
  while (start < rows.length) {
    const first = rows[start];
    if (typeof first !== 'object' || first === null) return undefined;
    const path = first.path;
    if (path !== undefined && typeof path !== 'string') return undefined;
    const remember = previous !== undefined && path !== undefined;
    const current = remember ? byPath.get(path) : undefined;
    const prior = remember ? previous.get(path)?.[current?.length ?? 0] : undefined;
    const run = reuseRun(rows, start, prior) ?? serializeRun(rows, start, path, remember);
    if (run === undefined) return undefined;
    if (remember) {
      if (current === undefined) byPath.set(path, [run]);
      else current.push(run);
    }
    runs.push(run);
    start = run.end;
  }
  return { runs, byPath };
}

function reuseRun(rows: readonly Measurement[], start: number, previous: MeasurementRun | undefined): MeasurementRun | undefined {
  if (previous?.immutable !== true) return undefined;
  const owned = previous.rows;
  const end = start + owned.length;
  if (end > rows.length || rows[end]?.path === previous.path) return undefined;
  for (let index = 0; index < owned.length; index++) if (rows[start + index] !== owned[index]) return undefined;
  return { ...previous, start, end, reused: true };
}

function serializeRun(rows: readonly Measurement[], start: number, path: string | undefined, remember: boolean): MeasurementRun | undefined {
  let immutable = remember;
  let end = start;
  do {
    const row = rows[end]!;
    if (!plainRow(row)) return undefined;
    if (path !== undefined && !ownsPath(row, path)) return undefined;
    // Only proved scalar data properties can use object identity as a change test.
    immutable &&= frozenScalarFields(row);
    end++;
  } while (end < rows.length && rows[end]?.path === path);
  const group = rows.slice(start, end);
  const original = JSON.stringify(group);
  let packed: string | undefined;
  if (path !== undefined) {
    const token = '"path":' + JSON.stringify(path);
    const placeholder = '"path":0';
    packed = original.replaceAll(token, placeholder);
    if (original.length - packed.length !== (end - start) * (token.length - placeholder.length)) return undefined;
  }
  return { path, start, end, packed, rows: group, summary: summaryRows(group), immutable };
}

function plainRow(row: unknown): row is Measurement {
  if (typeof row !== 'object' || row === null || types.isProxy(row)) return false;
  return Object.getPrototypeOf(row) === Object.prototype && !hasCustomJson(row);
}

function ownsPath(row: Measurement, path: string): boolean {
  const field = Object.getOwnPropertyDescriptor(row, 'path');
  return field?.value === path && field.enumerable === true;
}

function frozenScalarFields(row: Measurement): boolean {
  return Object.isFrozen(row) && Object.values(Object.getOwnPropertyDescriptors(row)).every(field =>
    Object.hasOwn(field, 'value') && (field.value === null || typeof field.value !== 'object'));
}

function canSerialize(rows: readonly Measurement[]): boolean {
  if (!Array.isArray(rows) || types.isProxy(rows) || Object.getPrototypeOf(rows) !== Array.prototype) return false;
  return !Object.hasOwn(rows, 'slice') && !hasCustomJson(rows) && !hasCustomJson(Object.prototype);
}

function hasCustomJson(value: object): boolean {
  return typeof (value as { toJSON?: unknown }).toJSON === 'function';
}
