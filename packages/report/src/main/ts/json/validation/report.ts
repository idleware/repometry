import { Ajv2020 } from 'ajv/dist/2020.js';
import metricCatalog from '../../../resources/report/json/metric-catalog-v1.schema.json' with { type: 'json' };
import schemaV2 from '../../../resources/report/json/report-v2.schema.json' with { type: 'json' };
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import { isMetricDescriptor } from '@repometry/core/internal/engine/manifest.js';
import { isFinding } from '@repometry/core/internal/model/finding.js';
import { canonicalMetricId } from '@repometry/core/internal/model/measurement.js';
import type { Measurement } from '@repometry/core/internal/model/measurement.js';
import { dependencyAdvisoryRecords, reportAdvisories, reportAdvisoryRecords } from '@repometry/core/internal/model/dependency-advisory.js';
import { isProjectMetadata } from '@repometry/core/internal/model/project-metadata.js';
import { lcovLines } from '@repometry/core/internal/model/line-coverage.js';
import { readLanguageSyntax, savedLanguageSyntax } from '@repometry/core/internal/model/saved-language-syntax.js';
import { digest } from '@repometry/core/internal/model/snapshot.js';
import type { Subject } from '@repometry/core/internal/model/source.js';
import { unpackJson } from '../wire/compact-json.js';
import { legacyStoredReportSchema, rebuildReport, storedReportRevision, storedReportSchema, treeStoreSchema } from '../store/report-tree.js';
import type { ObjectSource } from '../store/report-tree.js';
import type { CommitSummary } from '../wire/summary-model.js';
import { reportSchema } from '@repometry/core/internal/model/report.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import type { ReportReader as DomainReportReader, ReportWriter } from '@repometry/core/internal/ports/report.js';
import type { AdvisoryRecord } from '@repometry/core/internal/model/dependency-advisory.js';

export { reportSchema, validSubjectId } from '@repometry/core/internal/model/report.js';
export type { Diagnostic, Report } from '@repometry/core/internal/model/report.js';

export interface ReportReader extends DomainReportReader {
  subjects?(): Promise<readonly Subject[]>;
  readAdvisory?(id: string): Promise<AdvisoryRecord | undefined>;
  listSummaries?(): Promise<readonly CommitSummary[]>;
  exportReader?(): ExportReportReader;
}

export interface ReportStore extends ReportReader, ReportWriter {}

/** A bounded read-only session used by the static exporter. */
export interface ExportReportReader {
  readonly directory: string;
  ordered(subjects: readonly Subject[]): Promise<readonly Subject[]>;
  read(subject: Subject): Promise<{ readonly report: Report; readonly revision: string; readonly contents: string }>;
  open(subject: Subject): Promise<ExportInspection>;
  verifyObjects(ids: readonly string[]): Promise<void>;
  releaseDecodedObjects(): void;
  matches(subject: Subject, contents: string): Promise<boolean>;
}

export interface ExportInspection {
  readonly contents: string;
  read(): Promise<{ readonly report: Report; readonly revision: string; readonly objects?: readonly string[] }>;
}

// Readonly report snapshots keep the revision of the envelope they were read from. In-memory reports have no envelope.
const storedRevisions = new WeakMap<Report, string>();

/**
 * Reads a saved report file: a commit file whose rows live in `objects`, or a single-file report saved before
 * objects existed, which is read as it is. Both give the same report.
 */
export async function readStoredReport(text: string, subject: Subject, objects: ObjectSource,
  onRevision?: (revision: string) => void, verifiedMeasurements?: WeakMap<readonly unknown[], string>): Promise<Report> {
  const envelope: unknown = JSON.parse(text);
  if (isRecord(envelope) && (envelope.schema === storedReportSchema || envelope.schema === treeStoreSchema)) {
    const { schema: _schema, summary, ...body } = envelope;
    const revision = storedReportRevision(JSON.stringify(body), envelope.schema);
    if (subject.kind === 'commit' && (!isRecord(summary) || summary.revision !== revision)) {
      throw new Error(`Report revision mismatch: ${subject.id}`);
    }
    const groups: (readonly Readonly<Record<string, unknown>>[])[] | undefined = verifiedMeasurements && objects.rowsWithPath ? [] : undefined;
    const restored = await rebuildReport(body, objects, true, groups);
    const report = checkedSubject(restored, subject, groups && Array.isArray(restored.measurements) && isRecord(restored.definitions)
      ? { groups, verified: verifiedMeasurements! } : undefined);
    storedRevisions.set(report, revision);
    onRevision?.(revision);
    return report;
  }
  const value = isRecord(envelope) && envelope.schema === legacyStoredReportSchema ? await rebuildReport(envelope, objects) : unpackJson(envelope);
  const report = checkedSubject(value, subject);
  const expected = isRecord(envelope) && isRecord(envelope.summary) ? envelope.summary.revision : undefined;
  if (expected !== undefined || onRevision !== undefined) {
    const revision = reportRevision(report);
    if (expected !== undefined && expected !== revision) throw new Error(`Report revision mismatch: ${subject.id}`);
    onRevision?.(revision);
  }
  return report;
}

function checkedSubject(value: unknown, subject: Subject, measurements?: {
  readonly groups: readonly (readonly unknown[])[];
  readonly verified: WeakMap<readonly unknown[], string>;
}): Report {
  let report: Report;
  if (measurements && isRecord(value) && isRecord(value.definitions)) {
    const { groups, verified } = measurements;
    // The row schema is independent of the report. Required definition IDs are checked against these exact keys.
    const definitions = JSON.stringify(Object.keys(value.definitions).sort());
    const unchecked = groups.filter(group => verified.get(group) !== definitions);
    report = readReportWithCachedMeasurements(value as unknown as Report, unchecked as readonly (readonly Measurement[])[]);
    for (const group of unchecked) verified.set(group, definitions);
  } else {
    report = readReport(value);
  }
  if (report.subject.kind !== subject.kind || report.subject.id !== subject.id) throw new Error(`Report subject mismatch: ${subject.id}`);
  return report;
}

/** The verified identity of a stored snapshot, or the digest of a standalone report. */
export function reportRevision(report: Report): string {
  return storedRevisions.get(report) ?? digest(JSON.stringify(report));
}

export function compareReports(a: Report, b: Report): number {
  return b.generatedAt.localeCompare(a.generatedAt) || a.subject.id.localeCompare(b.subject.id);
}

const ajv = new Ajv2020({ schemas: [metricCatalog] });
const validate = ajv.compile<Report>(schemaV2);
const validateMeasurementRows = ajv.compile<readonly Measurement[]>({ type: 'array', items: { $ref: `${schemaV2.$id}#/$defs/measurement` } });

export function readReport(value: unknown): Report {
  return validatedReport(value);
}

/** A range save can skip the exact same frozen rows after the first validated report. */
export function readReportWithCachedMeasurements(value: Report, unchecked: readonly (readonly Measurement[])[]): Report {
  return validatedReport(value, unchecked);
}

function validatedReport(value: unknown, unchecked?: readonly (readonly Measurement[])[]): Report {
  if (!isRecord(value) || value.schema !== reportSchema) {
    throw new Error('Unsupported or missing report schema');
  }
  if (unchecked === undefined) {
    if (!validate(value)) throw new Error(`Invalid report: ${ajv.errorsText(validate.errors)}`);
  } else {
    if (!Array.isArray(value.measurements) || !validate({ ...value, measurements: [] })) {
      throw new Error(`Invalid report: ${ajv.errorsText(validate.errors)}`);
    }
    for (const group of unchecked) {
      if (!validateMeasurementRows(group)) throw new Error(`Invalid report: ${ajv.errorsText(validateMeasurementRows.errors)}`);
    }
  }
  // The optional path verifies the rest of the report and its unchecked measurement groups separately.
  return readValidatedReport(value as unknown as Report, unchecked);
}

function readValidatedReport(value: Report, unchecked?: readonly (readonly Measurement[])[]): Report {
  if (value.project !== undefined && !isProjectMetadata(value.project)) throw new Error('Invalid report: invalid project metadata');
  const definitionIds = Object.keys(value.definitions);
  if (new Set(definitionIds.map(canonicalMetricId)).size !== definitionIds.length) {
    throw new Error('Invalid report: the same measurement uses multiple IDs');
  }
  if (value.pluginData) {
    validateMetricCatalog(value.pluginData);
    validateProducts(value.pluginData.products);
  }
  validateScope(value.scope);
  validateFindings(value);
  for (const group of unchecked ?? [value.measurements]) validateMeasurements(value.definitions, group);
  return value;
}

type ReportPluginData = NonNullable<Report['pluginData']>;

function validateMetricCatalog({ metrics, measured, privateMetrics }: ReportPluginData): void {
  const ids = new Set(metrics.map(metric => metric.id));
  if (new Set([...ids].map(canonicalMetricId)).size !== metrics.length || !metrics.every(isMetricDescriptor)
    || [...measured, ...privateMetrics ?? []].some(id => !ids.has(id))) throw new Error('Invalid report: inconsistent metric catalog');
}

function validateProducts(products: ReportPluginData['products']): void {
  if (dependencyAdvisoryRecords.id in products) validateAdvisoryRecords(products);
  if (savedLanguageSyntax in products && !readLanguageSyntax(products)) {
    throw new Error('Invalid report: invalid language syntax');
  }
  const lines = products[lcovLines.id];
  if (lines && !lcovLines.accepts(lines[0]?.value)) throw new Error('Invalid report: LCOV line ranges must be sorted and merged');
}

function validateAdvisoryRecords(products: ReportPluginData['products']): void {
  const records = reportAdvisoryRecords(products);
  const scan = reportAdvisories(products);
  const linked = new Set(scan?.state === 'checked' ? scan.links.flatMap(({ ids }) => ids) : []);
  if (!records || !scan || records.length !== linked.size || records.some(record => !linked.has(record.id) || record.withdrawn)) {
    throw new Error('Invalid report: inconsistent advisory records');
  }
}

function validateFindings({ findings, ignoredFindings, appliedConfig }: Report): void {
  if (findings?.some(finding => !isFinding(finding))) throw new Error('Invalid report: inconsistent finding location');
  const ignore = appliedConfig.findingIgnore;
  if (ignoredFindings?.some(({ finding, matchedRule, reason }) => !isFinding(finding)
    || (matchedRule === undefined ? !reason?.trim() : !Array.isArray(ignore) || matchedRule >= ignore.length))) throw new Error('Invalid report: inconsistent ignored finding');
}

function validateMeasurements(definitions: Report['definitions'], group: readonly Measurement[]): void {
  for (const item of group) {
    if (!Object.hasOwn(definitions, item.definition)) throw new Error(`Unknown measurement definition: ${item.definition}`);
    if (item.covered === undefined || item.total === undefined) continue;
    if (item.covered > item.total || item.value !== (item.total === 0 ? null : item.covered / item.total)) {
      throw new Error('Invalid report: inconsistent coverage counts');
    }
  }
}

function validateScope({ files, parsed, recovered = 0 }: Report['scope']): void {
  if (parsed > files) throw new Error('Invalid report: parsed count exceeds source count');
  if (recovered > parsed) throw new Error('Invalid report: recovered count exceeds parsed count');
}
