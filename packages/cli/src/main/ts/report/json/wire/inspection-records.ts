import type { Finding } from '@repometry/core/internal/model/finding.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import type { FileLineCoverage } from '@repometry/core/internal/model/line-coverage.js';
import type { ComponentMetrics } from './component-model.js';
import type { DirectoryMetrics, FileMetricsReport, Metrics } from './file-metrics-model.js';
import type { InspectionAsset, InspectionDetails } from './inspection-details-model.js';
import type { ComplexFunction } from './public-history-model.js';
import { compactInspectionCoverage, restoreInspectionCoverage } from './inspection-coverage.js';
import type { WireLineCoverage } from './inspection-coverage.js';
import { inspectionHotspots } from './inspection-hotspots.js';
import { reconstructDirectories } from './directory-metrics.js';
import type { MetricDescriptor } from './summary-model.js';
import { compareInspectionPaths } from './inspection-path-index.js';
import type { InspectionPaths } from './inspection-path-index.js';

export type InspectionRecords = Readonly<Record<string, unknown>>;

type FileFinding = Omit<Finding, 'path' | 'related'> & {
  readonly related?: readonly (Omit<NonNullable<Finding['related']>[number], 'path'> & { readonly path: number })[];
};
type FunctionRow = readonly [name: string, line: number | null, complexity: number];
type DirectoryValues = Omit<DirectoryMetrics, 'path'>;
type DirectoryOverride = {
  readonly values: Partial<DirectoryValues>;
  readonly removed?: readonly (keyof DirectoryValues)[];
};
type PathRecord = {
  m?: Omit<Metrics, 'path'>;
  d?: DirectoryValues | DirectoryOverride;
  f?: FunctionRow[];
  x?: FileFinding[];
  c?: WireLineCoverage;
};
type FindingRun = [position: number, count: number];

export function isInspectionRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isInspectionPathKey(key: string): boolean {
  return /^(?:-1|0|[1-9][0-9]*)$/.test(key);
}

export function orderInspectionFunctions(left: ComplexFunction, right: ComplexFunction): number {
  return right.complexity - left.complexity || compareInspectionPaths(left.path, right.path) || (left.line ?? 0) - (right.line ?? 0);
}

export function inspectionRecords({ context, inspection }: InspectionAsset, paths: InspectionPaths): InspectionRecords {
  const { metrics, functions, findings, diagnostics, licenseInputs, components, lineCoverage, ...rest } = inspection;
  const { files, directories, hotspots: _, ...metricSections } = metrics;
  const records: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(metricSections)) if (value !== undefined) records['metrics.' + name] = value;
  for (const [name, value] of Object.entries(rest)) if (value !== undefined) records['inspection.' + name] = value;
  if (context !== undefined) records.context = context;
  records['inspection.diagnostics'] = diagnostics.map(({ path, ...row }) => path === undefined ? row : { ...row, path: paths.id(path) });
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
  if (findings !== undefined) {
    const runs: FindingRun[] = [];
    for (const { path, related, ...row } of findings) {
      const position = path === undefined ? -1 : paths.id(path);
      const locations = related?.map(({ path, ...location }) => ({ ...location, path: paths.id(path) }));
      (at(position).x ??= []).push({ ...row, ...(locations === undefined ? {} : { related: locations }) });
      const last = runs.at(-1);
      if (last?.[0] === position) last[1]++;
      else runs.push([position, 1]);
    }
    records.findings = runs;
  }
  return records;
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

export function restoreInspection(sha: string, records: InspectionRecords, paths: InspectionPaths, derive: boolean,
  compactCoverage: boolean): InspectionAsset {
  const files: Metrics[] = [];
  const directories: DirectoryMetrics[] = [];
  const updates = new Map<string, DirectoryOverride>();
  const functions: ComplexFunction[] = [];
  const coverage: [string, FileLineCoverage][] = [];
  const findings = new Map<number, FileFinding[]>();
  const metricSections: [string, unknown][] = [];
  const inspectionSections: [string, unknown][] = [];
  for (const [key, value] of Object.entries(records)) {
    if (key.startsWith('metrics.')) metricSections.push([key.slice('metrics.'.length), value]);
    else if (key.startsWith('inspection.')) inspectionSections.push([key.slice('inspection.'.length), value]);
    else if (isInspectionPathKey(key)) {
      if (!isInspectionRecord(value)) throw new Error('Invalid inspection path record');
      const position = Number(key);
      const row = value as PathRecord;
      if (row.d !== undefined) {
        const path = paths.path(position, true);
        if (derive) updates.set(path, directoryOverride(row.d));
        else directories.push({ ...row.d as DirectoryValues, path });
      }
      if (row.m !== undefined) files.push({ ...row.m, path: paths.path(position) });
      if (row.f !== undefined) {
        const path = paths.path(position);
        for (const [name, line, complexity] of row.f) functions.push({ path, name, line, complexity });
      }
      if (row.x !== undefined) findings.set(position, row.x);
      if (row.c !== undefined) coverage.push([paths.path(position), compactCoverage ? restoreInspectionCoverage(row.c) : row.c as FileLineCoverage]);
    }
  }
  files.sort((left, right) => compareInspectionPaths(left.path, right.path));
  if (derive) {
    const catalog = records['metrics.catalog'] as readonly MetricDescriptor[] | undefined;
    for (const row of restoreDirectories(files, catalog, updates)) directories.push(row);
  }
  directories.sort((left, right) => compareInspectionPaths(left.path, right.path));
  functions.sort(orderInspectionFunctions);
  const sections = Object.fromEntries(inspectionSections) as Omit<InspectionDetails, 'metrics' | 'functions' | 'findings' | 'lineCoverage'>;
  const metrics = { ...Object.fromEntries(metricSections), files, directories, hotspots: inspectionHotspots(files) } as unknown as FileMetricsReport;
  const inspection: InspectionDetails = { ...sections, metrics, functions,
    diagnostics: restoreDiagnostics(sections.diagnostics, paths),
    ...(sections.licenseInputs === undefined ? {} : { licenseInputs: sections.licenseInputs.map(row => ({ ...row, path: paths.path(row.path) })) }),
    ...(sections.components === undefined ? {} : { components: sections.components.map(row => restoreComponent(row, paths)) }),
    ...(records.coverage === true ? { lineCoverage: Object.fromEntries(coverage) } : {}),
    ...(records.findings === undefined ? {} : { findings: restoreFindings(records.findings, findings, paths) }),
  };
  return { schema: 'urn:repometry:schema:viewer-inspection:1', sha,
    ...(records.context === undefined ? {} : { context: records.context as InspectionAsset['context'] }), inspection } as InspectionAsset;
}

function directoryOverride(value: unknown): DirectoryOverride {
  if (!isInspectionRecord(value) || !isInspectionRecord(value.values)
    || (value.removed !== undefined && (!Array.isArray(value.removed) || !value.removed.every(key => typeof key === 'string')))) {
    throw new Error('Invalid inspection directory override');
  }
  return value as DirectoryOverride;
}

function restoreDirectories(files: readonly Metrics[], catalog: readonly MetricDescriptor[] | undefined,
  updates: ReadonlyMap<string, DirectoryOverride>): DirectoryMetrics[] {
  const directories = reconstructDirectories(files, catalog);
  for (const [path, { values, removed }] of updates) {
    const combined = { ...directories.get(path), ...values, path } as DirectoryMetrics;
    for (const key of removed ?? []) Reflect.deleteProperty(combined, key);
    directories.set(path, combined);
  }
  return [...directories.values()];
}

function restoreDiagnostics(rows: Report['diagnostics'], paths: InspectionPaths): Report['diagnostics'] {
  if (!Array.isArray(rows)) throw new Error('Invalid inspection diagnostics');
  return rows.map(({ path, ...row }) => path === undefined ? row : { ...row, path: paths.path(path) });
}

function restoreComponent({ component, paths: members }: ComponentMetrics, paths: InspectionPaths): ComponentMetrics {
  return { component, paths: members.map(id => paths.path(id)) };
}

function restoreFindings(value: unknown, groups: ReadonlyMap<number, FileFinding[]>, paths: InspectionPaths): Finding[] {
  if (!Array.isArray(value)) throw new Error('Invalid inspection finding order');
  const offsets = new Map<number, number>();
  const findings: Finding[] = [];
  for (const run of value) {
    if (!Array.isArray(run) || run.length !== 2) throw new Error('Invalid inspection finding run');
    const [position, count] = run as FindingRun;
    const rows = groups.get(position);
    const start = offsets.get(position) ?? 0;
    if (rows === undefined || !Number.isSafeInteger(count) || count < 1 || start + count > rows.length) {
      throw new Error('Invalid inspection finding range');
    }
    const path = position === -1 ? undefined : paths.path(position);
    for (const { related, ...row } of rows.slice(start, start + count)) {
      findings.push({ ...row, ...(path === undefined ? {} : { path }),
        ...(related === undefined ? {} : { related: related.map(location => ({ ...location, path: paths.path(location.path) })) }) });
    }
    offsets.set(position, start + count);
  }
  if ([...groups].some(([position, rows]) => offsets.get(position) !== rows.length)) throw new Error('Incomplete inspection finding order');
  return findings;
}
