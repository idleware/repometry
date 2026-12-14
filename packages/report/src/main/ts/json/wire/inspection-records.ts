import type { DirectoryMetrics } from './file-metrics-model.js';
import type { InspectionAsset } from './inspection-details-model.js';
import { compactInspectionCoverage } from './inspection-coverage.js';
import { reconstructDirectories } from './directory-metrics.js';
import type { InspectionPaths } from './inspection-path-index.js';
import type { DirectoryOverride, DirectoryValues, InspectionRecords, PathRecord } from './inspection-record-format.js';
import { linkRuns } from './inspection-record-order.js';

export { isInspectionPathKey, isInspectionRecord, orderInspectionFunctions } from './inspection-record-format.js';
export type { InspectionRecords, InspectionRecordVersion } from './inspection-record-format.js';
export { restoreInspection } from './restore-inspection.js';

/**
 * Diagnostics and findings stay in their path's record, so a change carries only the paths it touches; position -1
 * holds the rows without a path. Their order across paths is a chain of runs: each path lists its runs in order, each
 * run names the path of the next one, and `diagnostics` and `findings` name the path of the first run.
 */
export function inspectionRecords({ context, inspection }: InspectionAsset, paths: Pick<InspectionPaths, 'id'>): InspectionRecords {
  const { metrics, functions, findings, diagnostics, licenseInputs, components, lineCoverage, ...rest } = inspection;
  const { files, directories, hotspots: _, ...metricSections } = metrics;
  const records: Record<string, unknown> = {};
  addDefined(records, 'metrics.', metricSections);
  addDefined(records, 'inspection.', rest);
  if (context !== undefined) records.context = context;
  if (licenseInputs !== undefined) records['inspection.licenseInputs'] = licenseInputs.map(({ path, ...row }) => ({ ...row, path: paths.id(path) }));
  if (components !== undefined) records['inspection.components'] = components.map(({ component, paths: members }) =>
    ({ component, paths: members.map(path => paths.id(path)) }));
  if (lineCoverage !== undefined) records.coverage = true;

  function at(position: number): PathRecord {
    const stored = records[position] as PathRecord | undefined;
    if (stored !== undefined) return stored;
    const row: PathRecord = {};
    records[position] = row;
    return row;
  }
  for (const { path, ...row } of files) at(paths.id(path)).m = row;
  const derived = reconstructDirectories(files, metrics.catalog);
  for (const { path, ...row } of directories) {
    const difference = directoryDifference(row, derived.get(path));
    if (difference) at(paths.id(path, true)).d = difference;
  }
  for (const { path, name, line, complexity } of functions) (at(paths.id(path)).f ??= []).push([name, line, complexity]);
  for (const [path, value] of Object.entries(lineCoverage ?? {})) at(paths.id(path)).c = compactInspectionCoverage(value);
  records.diagnostics = linkRuns(diagnostics.map(({ path, ...row }) => [path === undefined ? -1 : paths.id(path), row] as const),
    position => at(position).g ??= [], position => at(position).go ??= []);
  if (findings !== undefined) {
    records.findings = linkRuns(findings.map(({ path, related, ...row }) => {
      const locations = related?.map(({ path, ...location }) => ({ ...location, path: paths.id(path) }));
      return [path === undefined ? -1 : paths.id(path), { ...row, ...(locations === undefined ? {} : { related: locations }) }] as const;
    }), position => at(position).x ??= [], position => at(position).xo ??= []);
  }
  return records;
}

function addDefined(records: Record<string, unknown>, prefix: string, values: object): void {
  for (const [name, value] of Object.entries(values)) if (value !== undefined) records[prefix + name] = value;
}

function directoryDifference(row: DirectoryValues, derived: DirectoryMetrics | undefined): DirectoryOverride | undefined {
  if (!derived) return { values: row };
  const { path: _, ...expected } = derived;
  const values = Object.fromEntries(Object.entries(row).filter(([key, value]) =>
    value !== expected[key as keyof DirectoryValues]
      && JSON.stringify(value) !== JSON.stringify(expected[key as keyof DirectoryValues]))) as Partial<DirectoryValues>;
  const removed = (Object.keys(expected) as (keyof DirectoryValues)[]).filter(key => !Object.hasOwn(row, key));
  return Object.keys(values).length || removed.length ? { values, ...(removed.length ? { removed } : {}) } : undefined;
}
