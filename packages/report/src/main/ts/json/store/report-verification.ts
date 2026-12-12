import { types } from 'node:util';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import { projectCommitSummary } from '../projections/commit-summary.js';
import { metricProjection } from '../projections/metric-values.js';
import { readReport, readReportWithCachedMeasurements } from '../validation/report.js';
import { validateSummaryRow } from '../validation/summary-validation.js';
import type { Report } from '../validation/report.js';
import { commitConfig, mapParts, rebuildReport, splitReport, storedReportRevision } from './report-tree.js';
import type { ObjectSource, Row } from './report-objects.js';
import type { ObjectsByPath } from './report-tree.js';
import type { PreviousSave } from './range-save-session.js';
import { measurementsForSummary, saveMeasurementRuns } from './saved-measurements.js';
import type { PreviousRuns } from './saved-measurements.js';

interface CheckedReport extends ReturnType<typeof splitReport> {
  readonly runs?: PreviousRuns;
}

export async function checkedReportObjects(report: Report, measured?: ReturnType<typeof saveMeasurementRuns>,
  previous?: ObjectsByPath): Promise<CheckedReport> {
  const checked = measured === undefined ? undefined : await checkedMeasurementRuns(report, measured, previous);
  if (checked !== undefined) return checked;
  const expected = JSON.stringify(report);
  const packed = splitReport({ ...report }, undefined, previous);
  if (JSON.stringify(await restore(packed)) === expected) return packed;
  // A custom JSON representation can change how a value is split.
  const normalized = splitReport(JSON.parse(expected) as Record<string, unknown>, undefined, previous);
  if (JSON.stringify(await restore(normalized)) === expected) return normalized;
  throw new Error(`The store cannot keep report ${report.subject.id} exactly`);
}

async function checkedMeasurementRuns(report: Report, measured: NonNullable<ReturnType<typeof saveMeasurementRuns>>,
  previous?: ObjectsByPath): Promise<CheckedReport | undefined> {
  const input = { ...report };
  const verifyObjects = !hasStableReportParts(input);
  const packed = splitReport(input, measured.runs, previous, verifyObjects);
  if (!verifyObjects) return { ...packed, runs: measured.byPath };
  // The lifted measurements were obtained from the same JSON as the input rows.
  const { stored, objects, verificationObjects } = packed;
  const empty = Object.freeze({});
  const source: ObjectSource = { read: async ids => ids.map(id => {
    const text = verificationObjects.get(id) ?? objects.get(id)!;
    return text === '{}' ? empty : JSON.parse(text) as unknown;
  }) };
  const restored = await rebuildReport({ ...stored, report: { ...stored.report, measurements: [] } }, source);
  return JSON.stringify(restored) === JSON.stringify({ ...input, measurements: [] }) ? { ...packed, runs: measured.byPath } : undefined;
}

function restore({ stored, objects }: ReturnType<typeof splitReport>) {
  const source: ObjectSource = { read: async ids => ids.map(id => JSON.parse(objects.get(id)!) as unknown) };
  return rebuildReport(stored, source);
}

function ordinaryReport(report: Report): boolean {
  return !types.isProxy(report) && Object.getPrototypeOf(report) === Object.prototype && !Object.hasOwn(report, 'toJSON')
    && Object.values(Object.getOwnPropertyDescriptors(report)).every(field => Object.hasOwn(field, 'value'));
}

export function prepareMeasurements(report: Report, previous: PreviousSave | undefined, reuse: boolean) {
  const definitions = !reuse || !isRecord(report.definitions) ? ''
    : JSON.stringify(Object.getOwnPropertyNames(report.definitions).sort());
  const measured = report.measurements?.length >= 10_000 && ordinaryReport(report)
    ? saveMeasurementRuns(report.measurements, !reuse ? undefined : previous?.runs ?? new Map()) : undefined;
  if (measured === undefined || previous?.definitions !== definitions) readReport(report);
  else readReportWithCachedMeasurements(report, measured.runs.filter(run => !run.reused).map(run => run.rows));
  return { definitions, measured };
}

export function checkedCommitSummary(report: Report, body: string, measured?: ReturnType<typeof saveMeasurementRuns>, runs?: PreviousRuns) {
  const revision = report.subject.kind === 'commit' ? storedReportRevision(body) : undefined;
  const summaryInput = measured === undefined || runs === undefined ? report : measurementsForSummary(report, measured.runs);
  if (revision === undefined) return undefined;
  const row = projectCommitSummary(summaryInput, revision, metricProjection(summaryInput));
  if (!validateSummaryRow(row)) throw new Error(`Invalid report summary: ${report.subject.id}`);
  return row;
}

/** Plain JSON parts can be split and joined by construction. Unusual JSON behavior uses the full round-trip check. */
function hasStableReportParts(report: Row): boolean {
  const { measurements: _rows, ...metadata } = report;
  if (!stableJson(metadata, 0)) return false;
  const config = metadata.appliedConfig;
  if (isRecord(config) && commitConfig.some(key => Object.hasOwn(config, key) && config[key] === undefined)) return false;
  let stable = true;
  mapParts(metadata, {
    list(_slot, rows) {
      if (!Array.isArray(rows)) return rows;
      for (const row of rows) {
        if (!isRecord(row) || typeof row.path === 'string' && !Object.prototype.propertyIsEnumerable.call(row, 'path')) stable = false;
      }
      return rows;
    },
    config: value => value, definitions: value => value, catalog: (_key, value) => value,
  });
  return stable;
}

function stableJson(value: unknown, depth: number): boolean {
  if (value === null || typeof value !== 'object') return typeof value !== 'function' && typeof value !== 'bigint' && typeof value !== 'symbol';
  if (depth >= 128 || types.isProxy(value) || Object.hasOwn(value, 'toJSON')) return false;
  return Array.isArray(value) ? stableArray(value, depth + 1) : stableRecord(value, depth + 1);
}

function stableArray(value: readonly unknown[], depth: number): boolean {
  if (Object.getPrototypeOf(value) !== Array.prototype || Object.hasOwn(value, Symbol.iterator)
    || Object.hasOwn(Array.prototype, 'toJSON')) return false;
  for (let index = 0; index < value.length; index++) {
    const field = Object.getOwnPropertyDescriptor(value, index);
    if (field === undefined || !Object.hasOwn(field, 'value') || !stableJson(field.value, depth)) return false;
  }
  return true;
}

function stableRecord(value: object, depth: number): boolean {
  if (Object.getPrototypeOf(value) !== Object.prototype || Object.hasOwn(Object.prototype, 'toJSON')) return false;
  for (const name of Object.keys(value)) {
    const field = Object.getOwnPropertyDescriptor(value, name)!;
    if (!Object.hasOwn(field, 'value') || !stableJson(field.value, depth)) return false;
  }
  return true;
}
