import type { Finding } from '@repometry/core/internal/model/finding.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import type { FileLineCoverage } from '@repometry/core/internal/model/line-coverage.js';
import type { ComponentMetrics } from './component-model.js';
import type { DirectoryMetrics, FileMetricsReport, Metrics } from './file-metrics-model.js';
import type { InspectionAsset, InspectionDetails } from './inspection-details-model.js';
import type { ComplexFunction } from './public-history-model.js';
import { restoreInspectionCoverage } from './inspection-coverage.js';
import { inspectionHotspots } from './inspection-hotspots.js';
import { reconstructDirectories } from './directory-metrics.js';
import type { MetricDescriptor } from './summary-model.js';
import { compareInspectionPaths } from './inspection-path-index.js';
import type { InspectionPaths } from './inspection-path-index.js';
import { isInspectionPathKey, isInspectionRecord, orderInspectionFunctions } from './inspection-record-format.js';
import type { DiagnosticRow, DirectoryOverride, DirectoryValues, FileFinding, InspectionRecordVersion,
  InspectionRecords, PathRecord } from './inspection-record-format.js';
import { legacyRows, linkedRows } from './inspection-record-order.js';

export function restoreInspection(sha: string, records: InspectionRecords, paths: InspectionPaths,
  version: InspectionRecordVersion): InspectionAsset {
  const derive = version >= 3;
  const linked = version >= 5;
  const { files, directories: storedDirectories, updates, functions, coverage, findings, diagnostics, diagnosticRuns, findingRuns,
    metricSections, inspectionSections } = collectRecords(records, paths, version);
  files.sort((left, right) => compareInspectionPaths(left.path, right.path));
  const directories = derive
    ? restoreDirectories(files, records['metrics.catalog'] as readonly MetricDescriptor[] | undefined, updates)
    : storedDirectories;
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
      : legacyRows(records.findings, findings, (position, row) => restoreFinding(position, row, paths)) }),
  };
  return { schema: 'urn:repometry:schema:viewer-inspection:1', sha,
    ...(records.context === undefined ? {} : { context: records.context as InspectionAsset['context'] }), inspection } as InspectionAsset;
}

function collectRecords(records: InspectionRecords, paths: InspectionPaths, version: InspectionRecordVersion) {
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
    else if (isInspectionPathKey(key)) collectPath(Number(key), value);
  }
  return { files, directories, updates, functions, coverage, findings, diagnostics, diagnosticRuns, findingRuns,
    metricSections, inspectionSections };

  function collectPath(position: number, value: unknown): void {
    if (!isInspectionRecord(value)) throw new Error('Invalid inspection path record');
    const row = value as PathRecord;
    if (row.d !== undefined) collectDirectory(position, row.d);
    if (row.m !== undefined) files.push({ ...row.m, path: paths.path(position) });
    if (row.f !== undefined) {
      const path = paths.path(position);
      for (const [name, line, complexity] of row.f) functions.push({ path, name, line, complexity });
    }
    if (row.x !== undefined) findings.set(position, row.x);
    if (row.c !== undefined) coverage.push([paths.path(position), version >= 4 ? restoreInspectionCoverage(row.c) : row.c as FileLineCoverage]);
    collectOrder(position, row);
  }

  function collectOrder(position: number, row: PathRecord): void {
    if (version < 5 && (row.g !== undefined || row.go !== undefined || row.xo !== undefined)) throw new Error('Invalid inspection path field');
    if (row.g !== undefined) diagnostics.set(position, row.g);
    if (row.go !== undefined) diagnosticRuns.set(position, row.go);
    if (row.xo !== undefined) findingRuns.set(position, row.xo);
  }

  function collectDirectory(position: number, row: NonNullable<PathRecord['d']>): void {
    const path = paths.path(position, true);
    if (version >= 3) updates.set(path, directoryOverride(row));
    else directories.push({ ...row as DirectoryValues, path });
  }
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
