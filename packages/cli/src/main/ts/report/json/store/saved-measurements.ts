import { types } from 'node:util';
import { canonicalMetricId, definitions } from '@repometry/core/internal/model/measurement.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import type { Measurement } from '@repometry/core/internal/model/measurement.js';

export interface MeasurementRun {
  readonly path: string | undefined;
  readonly start: number;
  readonly end: number;
  /** The original JSON without its array brackets, used by the report revision. */
  readonly original: string | Buffer;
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
  if (!Array.isArray(rows) || types.isProxy(rows) || Object.getPrototypeOf(rows) !== Array.prototype
    || Object.hasOwn(rows, 'slice') || hasCustomJson(rows) || hasCustomJson(Object.prototype)) return undefined;
  const runs: MeasurementRun[] = [];
  const byPath = new Map<string, MeasurementRun[]>();
  let start = 0;
  while (start < rows.length) {
    const first = rows[start];
    if (typeof first !== 'object' || first === null) return undefined;
    const path = first.path;
    if (path !== undefined && typeof path !== 'string') return undefined;
    const current = previous === undefined || path === undefined ? undefined : byPath.get(path);
    const prior = path === undefined ? undefined : previous?.get(path)?.[current?.length ?? 0];
    const run = reuseRun(rows, start, prior) ?? serializeRun(rows, start, path);
    if (run === undefined) return undefined;
    if (previous !== undefined && path !== undefined) {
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

function serializeRun(rows: readonly Measurement[], start: number, path: string | undefined): MeasurementRun | undefined {
  let immutable = true;
  let end = start;
  do {
    const row = rows[end]!;
    if (typeof row !== 'object' || row === null || types.isProxy(row) || Object.getPrototypeOf(row) !== Object.prototype || hasCustomJson(row)) return undefined;
    if (path !== undefined) {
      const field = Object.getOwnPropertyDescriptor(row, 'path');
      if (field?.value !== path || field.enumerable !== true) return undefined;
    }
    // Only proved scalar data properties can use object identity as a change test.
    immutable &&= Object.isFrozen(row) && Object.values(Object.getOwnPropertyDescriptors(row)).every(field =>
      Object.hasOwn(field, 'value') && (field.value === null || typeof field.value !== 'object'));
    end++;
  } while (end < rows.length && rows[end]?.path === path);
  const group = rows.slice(start, end);
  const original = JSON.stringify(group);
  let packed: string | undefined;
  if (path !== undefined) {
    const token = '"path":' + JSON.stringify(path);
    let replacements = 0;
    packed = original.replaceAll(token, () => {
      replacements++;
      return '"path":0';
    });
    if (replacements !== end - start) return undefined;
  }
  const json = original.slice(1, -1);
  return { path, start, end, original: immutable ? Buffer.from(json) : json, packed, rows: group, summary: summaryRows(group), immutable };
}

/** Remove detail that the existing repository-wide projection would discard. */
function summaryRows(rows: readonly Measurement[]): readonly Measurement[] {
  if (rows.length === 1) return rows;
  let cognitiveFile = false;
  let peak: Measurement | undefined;
  let ordinaryComplexity = true;
  for (const row of rows) {
    const id = canonicalMetricId(row.definition);
    if (row.target === 'file' && id === definitions.cognitiveComplexity) cognitiveFile = true;
    if (row.target !== 'function' || id !== definitions.complexity) continue;
    if (row.value !== null && (!Number.isSafeInteger(row.value) || row.value < 0)) ordinaryComplexity = false;
    if (peak === undefined || (row.value ?? -1) > (peak.value ?? -1)) peak = row;
  }
  if (!cognitiveFile && (!ordinaryComplexity || peak === undefined)) return rows;
  return rows.filter(row => {
    if (row.target !== 'function') return true;
    const id = canonicalMetricId(row.definition);
    if (id === definitions.complexity) return !ordinaryComplexity || row === peak;
    return id !== definitions.cognitiveComplexity || !cognitiveFile;
  });
}

export function measurementsForSummary(report: Report, runs: readonly MeasurementRun[]): Report {
  // The maximum is sufficient unless a catalog uses the same IDs in a different aggregation.
  const usesDifferentComplexity = report.pluginData?.metrics.some(metric =>
    canonicalMetricId(metric.id) === definitions.complexity && metric.aggregate !== 'max'
    || metric.ratio && [metric.ratio.of, metric.ratio.over].some(id => canonicalMetricId(id) === definitions.complexity));
  if (usesDifferentComplexity) return report;
  const measurements: Measurement[] = [];
  for (const run of runs) {
    for (const row of run.path === undefined ? run.rows : run.summary) measurements.push(row);
  }
  return { ...report, measurements };
}

function hasCustomJson(value: object): boolean {
  return typeof (value as { toJSON?: unknown }).toJSON === 'function';
}
