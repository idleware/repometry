import { Ajv2020 } from 'ajv/dist/2020.js';
import metricCatalog from '../../../resources/report/json/metric-catalog-v1.schema.json' with { type: 'json' };
import schemaV2 from '../../../resources/report/json/report-v2.schema.json' with { type: 'json' };
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import type { Measurement } from '@repometry/core/internal/model/measurement.js';
import { digest } from '@repometry/core/internal/model/snapshot.js';
import type { Subject } from '@repometry/core/internal/model/source.js';
import { readValidatedReport } from './validate-report-data.js';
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
  const schema = isRecord(envelope) ? envelope.schema : undefined;
  if (schema === storedReportSchema || schema === treeStoreSchema) {
    const { schema: _schema, summary, ...body } = envelope as Record<string, unknown>;
    const revision = storedReportRevision(JSON.stringify(body), schema);
    if (subject.kind === 'commit' && (!isRecord(summary) || summary.revision !== revision)) {
      throw new Error(`Report revision mismatch: ${subject.id}`);
    }
    const report = await readStoredBody(body, subject, objects, verifiedMeasurements);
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

async function readStoredBody(body: Record<string, unknown>, subject: Subject, objects: ObjectSource,
  verified: WeakMap<readonly unknown[], string> | undefined): Promise<Report> {
  const groups: (readonly Readonly<Record<string, unknown>>[])[] | undefined = verified && objects.rowsWithPath ? [] : undefined;
  const value = await rebuildReport(body, objects, true, groups);
  return checkedSubject(value, subject, groups && Array.isArray(value.measurements) && isRecord(value.definitions)
    ? { groups, verified: verified! } : undefined);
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

let validators: ReturnType<typeof reportValidators> | undefined;

function reportValidators() {
  const ajv = new Ajv2020({ schemas: [metricCatalog] });
  const validate = ajv.compile<Report>(schemaV2);
  const validateMeasurementRows = ajv.compile<readonly Measurement[]>({
    type: 'array', items: { $ref: `${schemaV2.$id}#/$defs/measurement` },
  });
  return { ajv, validate, validateMeasurementRows };
}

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
  const { ajv, validate, validateMeasurementRows } = validators ??= reportValidators();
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
