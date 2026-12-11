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

/** Detail schema versions: 3 derives directories, 4 changes single fields and compacts coverage, 5 keeps lists in path rows. */
export type InspectionRecordVersion = 2 | 3 | 4 | 5;

type FileFinding = Omit<Finding, 'path' | 'related'> & {
  readonly related?: readonly (Omit<NonNullable<Finding['related']>[number], 'path'> & { readonly path: number })[];
};
type DiagnosticRow = Omit<Report['diagnostics'][number], 'path'>;
type FunctionRow = readonly [name: string, line: number | null, complexity: number];
type DirectoryValues = Omit<DirectoryMetrics, 'path'>;
type DirectoryOverride = {
  readonly values: Partial<DirectoryValues>;
  readonly removed?: readonly (keyof DirectoryValues)[];
};
/** One run of a list's consecutive rows at one path: its length, then the path of the next run unless it is the last. */
type RunLink = [count: number] | [count: number, next: number];
type PathRecord = {
  m?: Omit<Metrics, 'path'>;
  d?: DirectoryValues | DirectoryOverride;
  f?: FunctionRow[];
  x?: FileFinding[];
  c?: WireLineCoverage;
  g?: DiagnosticRow[];
  go?: RunLink[];
  xo?: RunLink[];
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

/**
 * Diagnostics and findings stay in their path's record, so a change carries only the paths it touches; position -1
 * holds the rows without a path. Their order across paths is a chain of runs: each path lists its runs in order, each
 * run names the path of the next one, and `diagnostics` and `findings` name the path of the first run.
 */
export function inspectionRecords({ context, inspection }: InspectionAsset, paths: Pick<InspectionPaths, 'id'>): InspectionRecords {
  const { metrics, functions, findings, diagnostics, licenseInputs, components, lineCoverage, ...rest } = inspection;
  const { files, directories, hotspots: _, ...metricSections } = metrics;
  const records: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(metricSections)) if (value !== undefined) records['metrics.' + name] = value;
  for (const [name, value] of Object.entries(rest)) if (value !== undefined) records['inspection.' + name] = value;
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

/** Files each row under its path and links the runs; returns the position of the first run, or null for no rows. */
function linkRuns<T>(rows: readonly (readonly [number, T])[], list: (position: number) => T[],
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

function directoryDifference(row: DirectoryValues, derived: DirectoryMetrics | undefined): DirectoryOverride | undefined {
  if (!derived) return { values: row };
  const { path: _, ...expected } = derived;
  const values = Object.fromEntries(Object.entries(row).filter(([key, value]) =>
    value !== expected[key as keyof DirectoryValues]
      && JSON.stringify(value) !== JSON.stringify(expected[key as keyof DirectoryValues]))) as Partial<DirectoryValues>;
  const removed = (Object.keys(expected) as (keyof DirectoryValues)[]).filter(key => !Object.hasOwn(row, key));
  return Object.keys(values).length || removed.length ? { values, ...(removed.length ? { removed } : {}) } : undefined;
}

export function restoreInspection(sha: string, records: InspectionRecords, paths: InspectionPaths,
  version: InspectionRecordVersion): InspectionAsset {
  const derive = version >= 3;
  const compactCoverage = version >= 4;
  const linked = version >= 5;
  const files: Metrics[] = [];
  const directories: DirectoryMetrics[] = [];
  const updates = new Map<string, DirectoryOverride>();
  const functions: ComplexFunction[] = [];
  const coverage: [string, FileLineCoverage][] = [];
  const findings = new Map<number, FileFinding[]>();
  const diagnostics = new Map<number, DiagnosticRow[]>();
  const diagnosticRuns = new Map<number, unknown>();
  const findingRuns = new Map<number, unknown>();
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
      if (!linked && (row.g !== undefined || row.go !== undefined || row.xo !== undefined)) throw new Error('Invalid inspection path field');
      if (row.g !== undefined) diagnostics.set(position, row.g);
      if (row.go !== undefined) diagnosticRuns.set(position, row.go);
      if (row.xo !== undefined) findingRuns.set(position, row.xo);
    }
  }
  files.sort((left, right) => compareInspectionPaths(left.path, right.path));
  if (derive) {
    const catalog = records['metrics.catalog'] as readonly MetricDescriptor[] | undefined;
    for (const row of restoreDirectories(files, catalog, updates)) directories.push(row);
  }
  directories.sort((left, right) => compareInspectionPaths(left.path, right.path));
  functions.sort(orderInspectionFunctions);
  if (linked && inspectionSections.some(([name]) => name === 'diagnostics')) throw new Error('Invalid inspection diagnostics section');
  const sections = Object.fromEntries(inspectionSections) as Omit<InspectionDetails, 'metrics' | 'functions' | 'findings' | 'lineCoverage'>;
  const metrics = { ...Object.fromEntries(metricSections), files, directories, hotspots: inspectionHotspots(files) } as unknown as FileMetricsReport;
  if (linked && records.findings === undefined && (findings.size || findingRuns.size)) throw new Error('Invalid inspection finding order');
  const inspection: InspectionDetails = { ...sections, metrics, functions,
    diagnostics: linked
      ? linkedRows(records.diagnostics, diagnostics, diagnosticRuns).map(([position, row]) =>
        position === -1 ? row : { ...row, path: paths.path(position) })
      : restoreDiagnostics(sections.diagnostics, paths),
    ...(sections.licenseInputs === undefined ? {} : { licenseInputs: sections.licenseInputs.map(row => ({ ...row, path: paths.path(row.path) })) }),
    ...(sections.components === undefined ? {} : { components: sections.components.map(row => restoreComponent(row, paths)) }),
    ...(records.coverage === true ? { lineCoverage: Object.fromEntries(coverage) } : {}),
    ...(records.findings === undefined ? {} : { findings: linked
      ? linkedRows(records.findings, findings, findingRuns).map(([position, row]) => restoreFinding(position, row, paths))
      : restoreFindings(records.findings, findings, paths) }),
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

function restoreFinding(position: number, { related, ...row }: FileFinding, paths: InspectionPaths): Finding {
  return { ...row, ...(position === -1 ? {} : { path: paths.path(position) }),
    ...(related === undefined ? {} : { related: related.map(location => ({ ...location, path: paths.path(location.path) })) }) };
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
    for (const row of rows.slice(start, start + count)) findings.push(restoreFinding(position, row, paths));
    offsets.set(position, start + count);
  }
  if ([...groups].some(([position, rows]) => offsets.get(position) !== rows.length)) throw new Error('Incomplete inspection finding order');
  return findings;
}

/**
 * Follows the runs from the first one. A path's runs are taken in their order, so the walk visits each run at most
 * once and ends; every row and every run must lie on it.
 */
function linkedRows<T>(head: unknown, groups: ReadonlyMap<number, readonly T[]>, links: ReadonlyMap<number, unknown>): [number, T][] {
  const result: [number, T][] = [];
  const visits = new Map<number, number>();
  const offsets = new Map<number, number>();
  let position = head;
  while (position !== null) {
    if (typeof position !== 'number' || !Number.isSafeInteger(position)) throw new Error('Invalid inspection run reference');
    const visit = visits.get(position) ?? 0;
    const runs = links.get(position);
    const link: unknown = Array.isArray(runs) ? runs[visit] : undefined;
    if (!Array.isArray(link) || (link.length !== 1 && link.length !== 2)) throw new Error('Invalid inspection run');
    const rows = groups.get(position);
    const start = offsets.get(position) ?? 0;
    const count: unknown = link[0];
    if (rows === undefined || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1 || start + count > rows.length) {
      throw new Error('Invalid inspection run range');
    }
    for (let index = start; index < start + count; index++) result.push([position, rows[index]!]);
    offsets.set(position, start + count);
    visits.set(position, visit + 1);
    position = link.length === 2 ? link[1] as unknown : null;
    if (position === null && link.length === 2) throw new Error('Invalid inspection run reference');
  }
  if ([...groups].some(([key, rows]) => offsets.get(key) !== rows.length)
    || [...links].some(([key, runs]) => !Array.isArray(runs) || visits.get(key) !== runs.length)) {
    throw new Error('Incomplete inspection run chain');
  }
  return result;
}
