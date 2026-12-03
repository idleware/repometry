import { dependencyInventory, dependencySources } from '@repometry/core/internal/model/dependency-inventory.js';
import { isFinding } from '@repometry/core/internal/model/finding.js';
import type { Finding } from '@repometry/core/internal/model/finding.js';
import { licenseImportFormats } from '@repometry/core/internal/model/license-evidence.js';
import type { ImportedLicenseEvidence } from '@repometry/core/internal/model/license-evidence.js';
import { lcovLines } from '@repometry/core/internal/model/line-coverage.js';
import { coverageMeasurements, coverageMetricKinds } from '@repometry/core/internal/model/coverage-measurements.js';
import { measurements } from '@repometry/core/internal/model/measurement.js';
import type { Measurement } from '@repometry/core/internal/model/measurement.js';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import type { JsonValue, PluginData } from '@repometry/core/internal/model/plugin-data.js';
import type { Diagnostic, Report } from '@repometry/core/internal/model/report.js';
import { savedCoverageEvidence, savedLicenseEvidence, savedScannerEvidence } from '@repometry/core/internal/model/saved-imports.js';
import { digest, isExcludedDirectory } from '@repometry/core/internal/model/snapshot.js';
import type { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';

const coverageIds = new Set<string>(coverageMetricKinds.flatMap(({ ids }) => ids));
const coverageRatios = new Set<string>(coverageMetricKinds.map(({ ids }) => ids[0]));

type Config = Report['appliedConfig'];
type Excludes = (path: string) => boolean;
type ScannerEvidence = { readonly metadata: Readonly<Record<string, unknown>>; readonly findings: readonly Finding[] };

export interface SavedImports {
  readonly origin: string;
  readonly key: string;
  readonly coverage: ReturnType<typeof savedCoverage>;
  readonly scanners: readonly ScannerEvidence[];
  readonly license: ImportedLicenseEvidence | undefined;
  readonly ambiguousScanners: boolean;
}

export function recordsImports(config: Config): boolean {
  return isRecord(config.carriedImports) || isRecord(config.coverage) || [config.findingImports, config.licenseImports].some(rows => Array.isArray(rows) && rows.length > 0);
}

/** Loads report details only when a re-inspection actually needs saved imports. */
export async function savedImports(store: LocalReportStore, id: string, config: Config | undefined): Promise<SavedImports | undefined> {
  if (config === undefined || !recordsImports(config)) return undefined;
  const report = await store.read({ kind: 'commit', id });
  const coverage = savedCoverage(report);
  const ownScanners = scannerInputs(report);
  const scanners = ownScanners ?? legacyScanners(report);
  const formats = licenseImportFormats.filter(format => array(config.licenseImports).includes(format));
  const retainedLicenses = report.pluginData?.products[savedLicenseEvidence]?.[0]?.value;
  const inventory = dependencySources.accepts(retainedLicenses) ? retainedLicenses
    : dependencyInventory(report.pluginData?.products) ?? [];
  const licenseReaders = importOperations(report, 'licenseFiles');
  const license: ImportedLicenseEvidence | undefined = formats.length === 0 ? undefined : {
    formats, files: inventory.flatMap(source => source.format === undefined ? []
      : [{ path: source.path, format: source.format, bytes: new Uint8Array(), normalized: source }]),
    skipped: report.diagnostics.filter(({ operation, path }) => (operation === 'legal/import' || licenseReaders.has(operation))
      && path !== undefined)
      .map(({ path, message }) => ({ path: path!, message })),
  };
  const prior = isRecord(config.carriedImports) ? config.carriedImports : undefined;
  const key = typeof config.importKey === 'string' ? config.importKey : digest(JSON.stringify([
    config.coverage, config.findingImports, config.licenseImports, license?.files.map(({ normalized }) => normalized),
  ]));
  const ambiguousScanners = prior?.ambiguousScannerFindings === true
    || (ownScanners === undefined && scanners.length < array(config.findingImports).length);
  return { origin: typeof prior?.from === 'string' ? prior.from : report.generatedAt,
    key, coverage, scanners, license, ambiguousScanners };
}

export function selectLicenseEvidence(evidence: ImportedLicenseEvidence | undefined, excludes: Excludes) {
  if (evidence === undefined) return undefined;
  return { ...evidence, files: evidence.files.filter(({ path }) => !excludedPath(path, excludes)),
    skipped: evidence.skipped.filter(({ path }) => !excludedPath(path, excludes)) };
}

/** Keep normalized rows so another profile can reveal a path excluded by this run. */
export function retainScannerEvidence(report: Report, evidence: readonly ScannerEvidence[]): Report {
  return evidence.length === 0 ? report : withProduct(report, savedScannerEvidence, evidence);
}

function applyScannerEvidence(report: Report, evidence: readonly ScannerEvidence[], excludes: Excludes): Report {
  if (evidence.length === 0) return report;
  const retained = retainScannerEvidence(report, evidence);
  const findings = [...report.findings ?? []];
  const diagnostics = [...report.diagnostics];
  const findingImports = [];
  let applicable = false;
  for (const { metadata, findings: rows } of evidence) {
    const active = rows.flatMap(row => {
      if (row.path && excludedPath(row.path, excludes)) return [];
      const related = row.related?.filter(({ path }) => !excludedPath(path, excludes));
      return [{ ...row, related: related?.length ? related : undefined }];
    });
    findings.push(...active);
    findingImports.push({ ...metadata, imported: active.length });
    if (typeof metadata.units === 'number' && metadata.units > 0) applicable = true;
    if (typeof metadata.unmapped === 'number' && metadata.unmapped > 0) {
      diagnostics.push({ operation: `findings/${metadata.category}/${metadata.format}`, state: 'partial',
        message: `${metadata.unmapped} finding locations could not be mapped to the source` });
    }
  }
  return { ...retained, findings, diagnostics, appliedConfig: { ...retained.appliedConfig, findingImports },
    status: diagnostics.length > report.diagnostics.length ? 'partial'
      : report.status === 'not-applicable' && applicable ? 'complete' : report.status };
}

export function carrySavedImports(report: Report, saved: SavedImports, excludes: Excludes, coverageScope: (path: string) => boolean): Report {
  const withCoverage = saved.coverage === undefined ? report : applyCoverage(report, saved.coverage, coverageScope);
  const withScanners = applyScannerEvidence(withCoverage, saved.scanners, excludes);
  const withLicenses = saved.license === undefined ? withScanners
    : withProduct(withScanners, savedLicenseEvidence, saved.license.files.flatMap(({ normalized }) => normalized ?? []));
  const provenance = { from: saved.origin, ...(saved.coverage === undefined ? {} : { coverage: true }),
    ...(saved.scanners.length ? { findings: true } : {}), ...(saved.license === undefined ? {} : { sbom: true }),
    ...(saved.ambiguousScanners ? { ambiguousScannerFindings: true } : {}) };
  const ambiguity: Diagnostic = { operation: 'findings/carry', state: 'partial',
    message: 'Older import metadata could not distinguish some scanner rows. Re-import the original scanner report to recover those rows.' };
  return { ...withLicenses, appliedConfig: { ...withLicenses.appliedConfig, carriedImports: provenance },
    ...(saved.ambiguousScanners ? { diagnostics: [...withLicenses.diagnostics, ambiguity], status: 'partial' } : {}) };
}

interface CoverageEvidence {
  readonly config: Readonly<Record<string, unknown>>;
  readonly rows: readonly Measurement[];
  readonly lines: ReturnType<typeof readLines>;
  readonly diagnostics: readonly Diagnostic[];
  readonly metrics: PluginData['metrics'];
}

function readLines(value: unknown) {
  return lcovLines.accepts(value) ? value : undefined;
}

function savedCoverage(report: Report): CoverageEvidence | undefined {
  const coverage = report.appliedConfig.coverage;
  if (!isRecord(coverage)) return undefined;
  const source = report.pluginData?.products[savedCoverageEvidence]?.[0]?.value;
  const coverageReaders = importOperations(report, 'lcov');
  const lines = report.pluginData?.products[lcovLines.id]?.[0];
  const diagnostics = report.diagnostics.filter(({ operation }) => operation === 'coverage/carry'
    || coverageReaders.has(operation) || operation === lines?.operation);
  if (isRecord(source) && isRecord(source.config) && measurements.accepts(source.rows)) {
    return { config: source.config, rows: source.rows, lines: readLines(source.lines), diagnostics,
      metrics: report.pluginData?.metrics.filter(({ id }) => coverageIds.has(id)) ?? [] };
  }
  return { config: coverage, rows: report.measurements.filter(({ definition, target }) => target === 'file' && coverageRatios.has(definition)),
    lines: readLines(lines?.value), diagnostics,
    metrics: report.pluginData?.metrics.filter(({ id }) => coverageIds.has(id)) ?? [] };
}

function applyCoverage(report: Report, { config, rows, lines, metrics, diagnostics }: CoverageEvidence,
  contains: (path: string) => boolean): Report {
  const retained = withProduct(report, savedCoverageEvidence, { config, rows, lines });
  const data = retained.pluginData!;
  const selected = coverageMetricKinds.flatMap(kind => coverageMeasurements(rows.flatMap(({ definition, path, covered, total }) =>
    definition === kind.ids[0] && path !== undefined && contains(path) && typeof covered === 'number' && typeof total === 'number'
      ? [{ path, covered, total }] : []), kind));
  const visible = lines === undefined ? undefined : Object.fromEntries(Object.entries(lines).filter(([path]) => contains(path)));
  const products = visible === undefined ? data.products : {
    ...data.products, [lcovLines.id]: [{ operation: 'coverage/carry', value: jsonValue(visible) }],
  };
  const currentMetrics = new Set(data.metrics.map(({ id }) => id));
  const relevantDiagnostics = diagnostics.filter(({ path }) => path === undefined || contains(path))
    .map(row => ({ ...row, operation: 'coverage/carry' }));
  return { ...retained, appliedConfig: { ...retained.appliedConfig, coverage: config },
    ...(relevantDiagnostics.length ? { status: 'partial', diagnostics: [...retained.diagnostics, ...relevantDiagnostics] } : {}),
    definitions: { ...retained.definitions, ...Object.fromEntries(metrics.flatMap(({ id, description, label }) => [[id, description ?? label]])) },
    measurements: [...retained.measurements, ...selected], pluginData: { ...data, products,
      ...(visible === undefined ? {} : { contracts: { ...data.contracts, [lcovLines.id]: true } }),
      measured: [...new Set([...data.measured, ...metrics.map(({ id }) => id)])],
      metrics: [...data.metrics, ...metrics.filter(({ id }) => !currentMetrics.has(id))] } };
}

function withProduct(report: Report, id: string, value: unknown): Report {
  const data: PluginData = report.pluginData ?? { metrics: [], measured: [], rules: [], products: {} };
  return { ...report, pluginData: { ...data, contracts: { ...data.contracts, [id]: true },
    products: { ...data.products, [id]: [{ operation: 'imports/evidence', value: jsonValue(value) }] } } };
}

function scannerInputs(report: Report): readonly ScannerEvidence[] | undefined {
  const value = report.pluginData?.products[savedScannerEvidence]?.[0]?.value;
  if (!Array.isArray(value)) return undefined;
  return value.flatMap(record => isRecord(record) && isRecord(record.metadata) && Array.isArray(record.findings)
    ? [{ metadata: record.metadata, findings: record.findings.filter(isFinding) }] : []);
}

function legacyScanners(report: Report): readonly ScannerEvidence[] {
  const metadata = array(report.appliedConfig.findingImports).filter(isRecord);
  const rows = [...report.findings ?? [], ...report.ignoredFindings?.map(({ finding }) => finding) ?? []];
  return metadata.flatMap(item => {
    const tools = array(item.tools).filter(isRecord).map(({ name }) => name);
    const matches = rows.filter(row => row.category === item.category && tools.includes(row.tool));
    const known = typeof item.imported === 'number' && matches.length === item.imported;
    const overlapping = metadata.some(other => other !== item && other.category === item.category
      && array(other.tools).filter(isRecord).some(({ name }) => tools.includes(name)));
    // An older report can mix native and imported findings from the same scanner. Carry only proven identities.
    return known && !overlapping ? [{ metadata: item, findings: matches }] : [];
  });
}

function importOperations(report: Report, port: string): ReadonlySet<string> {
  return new Set(array(report.appliedConfig.operations).flatMap(operation => {
    if (!isRecord(operation) || typeof operation.key !== 'string' || !isRecord(operation.inputs)) return [];
    return Object.values(operation.inputs).some(input => isRecord(input) && input.external === port) ? [operation.key] : [];
  }));
}

function array(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function excludedPath(path: string, excludes: Excludes): boolean {
  return excludes(path) || path.split('/').slice(0, -1).some(isExcludedDirectory);
}

function jsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}
