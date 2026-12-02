import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual, types } from 'node:util';
import { digest } from '@repometry/core/internal/model/snapshot.js';
import type { Subject } from '@repometry/core/internal/model/snapshot.js';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import { dependencyCounts, needsDependencyCountRefresh } from '../projections/dependencies.js';
import { commitSummary, needsMaintainabilityRefresh, orderSummaries, projectCommitSummary, repositorySummary } from '../projections/commit-summary.js';
import { metricProjection } from '../projections/metric-values.js';
import { summarySchema } from '../wire/summary-model.js';
import type { CommitSummary, DependencyCounts } from '../wire/summary-model.js';
import { compactJsonSchema } from '../wire/compact-json.js';
import { compareReports, readReport, readReportWithCachedMeasurements, readStoredReport, reportRevision, reportSchema, validSubjectId } from '../validation/report.js';
import type { ExportReportReader, Report, ReportStore } from '../validation/report.js';
import { metaManifest } from '../validation/metabranch.js';
import { validateSummaryRow } from '../validation/summary-validation.js';
import { checkDirectory, ensureDirectory, hasCode } from './directory.js';
import { LocalObjectStore } from './object-store.js';
import { replaceFile } from './replace-file.js';
import { readLocalAdvisory, writeLocalAdvisory } from './advisory-files.js';
import { writeLocalRegistryRecord } from './registry-files.js';
import { reportRegistryRecords } from '@repometry/core/internal/model/dependency-registry.js';
import { reportAdvisoryRecords } from '@repometry/core/internal/model/dependency-advisory.js';
import type { AdvisoryRecord } from '@repometry/core/internal/model/dependency-advisory.js';
import { ObjectCache, objectBucket, hasStableReportParts, rebuildReport, splitReport, storedReportSchema } from './report-tree.js';
import type { ObjectSource, ObjectsByPath } from './report-tree.js';
import { measurementsForSummary, saveMeasurementRuns } from './saved-measurements.js';
import type { MeasurementRun, PreviousRuns } from './saved-measurements.js';

const headerStart = `{"schema":"${storedReportSchema}"`;
// Reports saved before objects carried the same summary header under the compact JSON schema.
const summaryHeaders = [headerStart, `{"schema":"${compactJsonSchema}"`].map(start => `${start},"summary":`);

interface CheckedReport extends ReturnType<typeof splitReport> {
  readonly revision?: string;
  readonly runs?: PreviousRuns;
}

async function checkedReportObjects(report: Report, measured?: ReturnType<typeof saveMeasurementRuns>,
  previous?: ObjectsByPath): Promise<CheckedReport> {
  if (measured !== undefined) {
    const checked = await checkedMeasurementRuns(report, measured.runs, previous);
    if (checked !== undefined) return { ...checked, runs: measured.byPath };
  }
  const packed = splitReport({ ...report }, undefined, previous);
  const revision = compareReport(report, await restore(packed));
  if (revision !== undefined) return { ...packed, revision: report.subject.kind === 'commit' ? revision : undefined };
  // A custom JSON representation can change how a value is split.
  const expected = JSON.stringify(report);
  const normalized = splitReport(JSON.parse(expected) as Record<string, unknown>, undefined, previous);
  if (JSON.stringify(await restore(normalized)) === expected) {
    return { ...normalized, revision: report.subject.kind === 'commit' ? digest(expected) : undefined };
  }
  throw new Error(`The store cannot keep report ${report.subject.id} exactly`);
}

async function checkedMeasurementRuns(report: Report, runs: readonly MeasurementRun[],
  previous?: ObjectsByPath): Promise<CheckedReport | undefined> {
  const input = { ...report };
  const verifyObjects = !hasStableReportParts(input);
  const packed = splitReport(input, runs, previous, verifyObjects);
  let restored: Readonly<Record<string, unknown>> | undefined;
  if (verifyObjects) {
    const { stored, objects, verificationObjects } = packed;
    const empty = Object.freeze({});
    const source: ObjectSource = { read: async ids => ids.map(id => {
      const text = verificationObjects.get(id) ?? objects.get(id)!;
      return text === '{}' ? empty : JSON.parse(text) as unknown;
    }) };
    // The lifted measurements were generated from the same JSON that goes into the hash.
    restored = await rebuildReport({ ...stored, report: { ...stored.report, measurements: [] } }, source);
  }
  const envelope = reportEnvelope(report, restored);
  if (envelope === undefined) return undefined;
  if (report.subject.kind !== 'commit') return packed;
  const hash = createHash('sha256').update(envelope.before).update('[');
  for (const run of runs) {
    if (run.start) hash.update(',');
    hash.update(run.original);
  }
  return { ...packed, revision: hash.update(']').update(envelope.after).digest('hex') };
}

function restore({ stored, objects }: ReturnType<typeof splitReport>) {
  const source: ObjectSource = { read: async ids => ids.map(id => JSON.parse(objects.get(id)!) as unknown) };
  return rebuildReport(stored, source);
}

/** Checks the round trip, hashing the same JSON as reportRevision without serializing the rows a third time. */
function compareReport(report: Report, restored: Readonly<Record<string, unknown>>): string | undefined {
  const rows = report.measurements;
  const restoredRows = restored.measurements;
  const customJson = (value: object): boolean => typeof (value as { toJSON?: unknown }).toJSON === 'function';
  if (customJson(report) || customJson(rows) || rows.some(customJson)) return undefined;
  if (!Array.isArray(restoredRows) || restoredRows.length !== rows.length) return undefined;
  const envelope = reportEnvelope(report, restored);
  if (envelope === undefined) return undefined;
  const hash = report.subject.kind === 'commit' ? createHash('sha256') : undefined;
  hash?.update(envelope.before).update('[');
  const chunk = 4096;
  for (let start = 0; start < rows.length; start += chunk) {
    const text = JSON.stringify(rows.slice(start, start + chunk));
    if (text !== JSON.stringify(restoredRows.slice(start, start + chunk))) return undefined;
    if (start) hash?.update(',');
    hash?.update(text.slice(1, -1));
  }
  return hash?.update(']').update(envelope.after).digest('hex') ?? '';
}

function reportEnvelope(report: Report, restored?: Readonly<Record<string, unknown>>) {
  const marker = randomUUID();
  const envelope = JSON.stringify({ ...report, measurements: marker });
  if (restored !== undefined && envelope !== JSON.stringify({ ...restored, measurements: marker })) return undefined;
  const token = JSON.stringify(marker);
  const position = envelope.indexOf(token);
  if (position === -1 || envelope.indexOf(token, position + token.length) !== -1) return undefined;
  return { before: envelope.slice(0, position), after: envelope.slice(position + token.length) };
}

function ordinaryReport(report: Report): boolean {
  return !types.isProxy(report) && Object.getPrototypeOf(report) === Object.prototype && !Object.hasOwn(report, 'toJSON')
    && Object.values(Object.getOwnPropertyDescriptors(report)).every(field => Object.hasOwn(field, 'value'));
}

interface PreviousSave {
  readonly directory: string;
  readonly buckets: ReadonlyMap<string, string>;
  readonly ids: ReadonlySet<string>;
  readonly runs?: PreviousRuns;
  readonly definitions: string;
  readonly objects?: ObjectsByPath;
}

interface SaveSession {
  previous?: PreviousSave;
}

const savingRange = new AsyncLocalStorage<SaveSession>();

/** A range worker remembers the immutable objects it just published, for this range only. */
export function rangeSaveSession() {
  const session: SaveSession = {};
  return <T>(save: () => T): T => savingRange.run(session, save);
}

async function objectBuckets(directory: string, names: Iterable<string>): Promise<ReadonlyMap<string, string>> {
  const root = join(directory, 'objects');
  const buckets = new Map<string, string>();
  await Promise.all([...names].map(async name => {
    try {
      const folder = await lstat(join(root, name), { bigint: true });
      if (folder.isDirectory()) buckets.set(name, `${folder.dev}:${folder.ino}:${folder.mtimeNs}:${folder.ctimeNs}`);
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error;
    }
  }));
  return buckets;
}

async function missingObjects(directory: string, objects: ReadonlyMap<string, string>, previous: PreviousSave) {
  const buckets = await objectBuckets(directory, previous.buckets.keys());
  const unchanged = new Set<string>();
  for (const [bucket, stamp] of buckets) if (previous.buckets.get(bucket) === stamp) unchanged.add(bucket);
  const toWrite = new Map<string, string>();
  for (const [id, text] of objects) {
    if (!previous.ids.has(id) || !unchanged.has(objectBucket(id))) toWrite.set(id, text);
  }
  return toWrite;
}

export class LocalReportStore implements ReportStore {
  readonly objects: LocalObjectStore;
  private readonly cache = new ObjectCache();
  private readonly dependencyHeaders = new Map<string, { readonly revision: string; readonly counts: DependencyCounts | undefined }>();

  constructor(private readonly directory: string) {
    this.objects = new LocalObjectStore(directory);
  }

  async save(report: Report, { deferSummary = false } = {}): Promise<void> {
    const session = deferSummary ? savingRange.getStore() : undefined;
    const previous = session?.previous?.directory === this.directory ? session.previous : undefined;
    const definitions = session === undefined || !isRecord(report.definitions) ? ''
      : JSON.stringify(Object.getOwnPropertyNames(report.definitions).sort());
    const measured = session !== undefined && report.measurements?.length >= 10_000 && ordinaryReport(report)
      ? saveMeasurementRuns(report.measurements, previous?.runs ?? new Map()) : undefined;
    if (measured === undefined || previous?.definitions !== definitions) readReport(report);
    else readReportWithCachedMeasurements(report, measured.runs.filter(run => !run.reused).map(run => run.rows));
    const base = join(this.directory, subjectFolder(report.subject.kind));
    const folder = this.folder(report.subject);
    await mkdir(this.directory, { mode: 0o700, recursive: true });
    await ensureDirectory(base);
    await ensureDirectory(folder);
    const { stored, objects, revision, runs, byPath } = await checkedReportObjects(report, measured,
      session === undefined ? undefined : previous?.objects ?? new Map());
    const summaryInput = measured === undefined || runs === undefined ? report : measurementsForSummary(report, measured.runs);
    const row = revision === undefined ? undefined : projectCommitSummary(summaryInput, revision, metricProjection(summaryInput));
    if (row && !validateSummaryRow(row)) throw new Error(`Invalid report summary: ${report.subject.id}`);
    await replaceFile(this.directory, 'manifest.json', `${JSON.stringify(metaManifest, null, 2)}\n`, true);
    // Objects go first, so a published commit file never names a missing object.
    await this.objects.write(previous === undefined ? objects : await missingObjects(this.directory, objects, previous));
    for (const record of reportAdvisoryRecords(report.pluginData?.products) ?? []) {
      await writeLocalAdvisory(this.directory, record);
    }
    for (const record of reportRegistryRecords(report.pluginData?.products) ?? []) {
      await writeLocalRegistryRecord(this.directory, record);
    }
    // Keep the small index row on the first line of the same atomic file as the report.
    const body = JSON.stringify(stored).slice(1);
    await replaceFile(folder, 'report.json', row ? `${headerStart},"summary":${JSON.stringify(row)},\n${body}\n` : `${headerStart},${body}\n`);
    if (session !== undefined) {
      const ids = new Set(objects.keys());
      session.previous = { directory: this.directory, buckets: await objectBuckets(this.directory, new Set([...ids].map(objectBucket))),
        ids, runs, definitions, objects: byPath };
    }
    if (report.subject.kind === 'commit' && !deferSummary) await this.refreshSummary();
  }

  read(subject: Subject): Promise<Report> {
    return this.readWith(subject, this.objects.source(this.cache));
  }

  exportReader(): ExportReportReader {
    const objects = this.objects.source(new ObjectCache(16 * 1024 * 1024, true));
    return {
      directory: this.directory,
      ordered: subjects => this.exportOrder(subjects),
      read: async subject => {
        const text = await this.text(subject);
        let revision = '';
        const report = await readStoredReport(text, subject, objects, value => { revision = value; });
        return { report, revision, contents: digest(text) };
      },
      matches: async (subject, contents) => digest(await this.text(subject)) === contents,
    };
  }

  private async exportOrder(subjects: readonly Subject[]): Promise<readonly Subject[]> {
    // The digest is only a locality hint. Every report is still verified and supplies the exported summary.
    let summary: unknown;
    try {
      const path = join(this.directory, 'summary.json');
      const file = await lstat(path);
      if (!file.isFile() || file.size > 32 * 1024 * 1024) return subjects;
      summary = JSON.parse(await readFile(path, 'utf8'));
    } catch {
      return subjects;
    }
    if (!isRecord(summary) || !Array.isArray(summary.commits)) return subjects;
    const ranks = new Map<string, number>();
    summary.commits.forEach((row: unknown, index: number) => {
      if (isRecord(row) && typeof row.sha === 'string') ranks.set(row.sha, index);
    });
    return [...subjects].sort((a, b) => (ranks.get(a.id) ?? ranks.size) - (ranks.get(b.id) ?? ranks.size));
  }

  readAdvisory(id: string): Promise<AdvisoryRecord | undefined> {
    return readLocalAdvisory(this.directory, id);
  }

  async list(): Promise<readonly Report[]> {
    const objects = this.objects.source(this.cache);
    const reports: Report[] = [];
    for (const subject of await this.subjects()) {
      try {
        reports.push(await this.readWith(subject, objects));
      } catch (error) {
        // A writer may have created the directory but not published its report yet.
        if (!hasCode(error, 'ENOENT')) throw error;
      }
    }
    return reports.sort(compareReports);
  }

  /** Saved subjects by folder name, whether or not their report is published yet. */
  async subjects(): Promise<readonly Subject[]> {
    const subjects: Subject[] = [];
    for (const kind of ['commit', 'working-tree'] as const) {
      const base = join(this.directory, subjectFolder(kind));
      try {
        await checkDirectory(base);
      } catch (error) {
        if (hasCode(error, 'ENOENT')) continue;
        throw error;
      }
      for (const entry of await readdir(base, { withFileTypes: true })) {
        if (entry.isDirectory() && validSubjectId(kind, entry.name)) subjects.push({ kind, id: entry.name });
      }
    }
    return subjects;
  }

  /** The analysis profile of a saved commit, read without rebuilding its report; undefined for older stored forms. */
  async savedProfile(id: string): Promise<string | undefined> {
    const config = await this.savedAppliedConfig(id, false);
    return typeof config?.profile === 'string' ? config.profile : undefined;
  }

  /** Read the applied configuration without loading the objects that hold measurements. */
  async savedAppliedConfig(id: string, includeLegacy = true): Promise<Report['appliedConfig'] | undefined> {
    const subject = { kind: 'commit', id } as const;
    const text = await this.text(subject);
    const stored: unknown = JSON.parse(text);
    if (!isRecord(stored)) return undefined;
    const objects = this.objects.source(this.cache);
    if (includeLegacy && (stored.schema === compactJsonSchema || stored.schema === reportSchema)) {
      return (await readStoredReport(text, subject, objects)).appliedConfig;
    }
    if (typeof stored.profile !== 'string') return undefined;
    const [profile] = await objects.read([stored.profile]);
    return isRecord(profile) && isRecord(profile.appliedConfig) ? profile.appliedConfig : undefined;
  }

  /** The saved report file of a subject. */
  async text(subject: Subject): Promise<string> {
    const folder = this.folder(subject);
    const path = join(folder, 'report.json');
    await checkDirectory(join(this.directory, subjectFolder(subject.kind)));
    await checkDirectory(folder);
    if (!(await lstat(path)).isFile()) throw new Error(`Expected a report file: ${path}`);
    return readFile(path, 'utf8');
  }

  async listSummaries(): Promise<readonly CommitSummary[]> {
    const base = join(this.directory, 'commits');
    try {
      await checkDirectory(base);
    } catch (error) {
      if (hasCode(error, 'ENOENT')) return [];
      throw error;
    }
    const entries = await readdir(base, { withFileTypes: true });
    const summaries: CommitSummary[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !validSubjectId('commit', entry.name)) continue;
      const subject = { kind: 'commit', id: entry.name } as const;
      const path = join(base, entry.name, 'report.json');
      try {
        if (!(await lstat(path)).isFile()) throw new Error(`Expected a report file: ${path}`);
        summaries.push(await this.summary(subject, path));
      } catch (error) {
        if (!hasCode(error, 'ENOENT')) throw error;
      }
    }
    return orderSummaries(summaries);
  }

  private async summary(subject: Subject, path: string): Promise<CommitSummary> {
    const row = await readSummaryHeader(path, subject.id);
    if (row === undefined) return commitSummary(await this.read(subject));
    if (!needsDependencyCountRefresh(row) || row.revision === undefined) {
      this.dependencyHeaders.delete(subject.id);
      return row;
    }
    // Older headers may lack counts or show zero direct dependencies when directness was unrecorded.
    const cached = this.dependencyHeaders.get(subject.id);
    if (cached?.revision === row.revision) return cached.counts ? { ...row, dependencies: cached.counts } : row;
    const report = await this.read(subject);
    const summary = reportRevision(report) === row.revision ? row : commitSummary(report);
    const counts = dependencyCounts(report);
    if (summary.revision !== undefined) this.dependencyHeaders.set(subject.id, { revision: summary.revision, counts });
    return counts ? { ...summary, dependencies: counts } : summary;
  }

  async refreshSummary(): Promise<void> {
    const path = join(this.directory, 'summary.json');
    try {
      if (!(await lstat(path)).isFile()) throw new Error('Expected a regular summary.json file');
      const current: unknown = JSON.parse(await readFile(path, 'utf8'));
      if (!isRecord(current) || current.schema !== summarySchema) throw new Error('Existing summary.json is not a Repometry summary');
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error;
    }
    for (let attempt = 0; attempt < 8; attempt++) {
      const commits = await this.listSummaries();
      await replaceFile(this.directory, 'summary.json', `${JSON.stringify(repositorySummary(commits))}\n`);
      if (isDeepStrictEqual(commits, await this.listSummaries())) return;
    }
    throw new Error('Reports kept changing during summary publication. The inspection is saved and the summary can be refreshed by retrying.');
  }

  private async readWith(subject: Subject, objects: ObjectSource): Promise<Report> {
    return readStoredReport(await this.text(subject), subject, objects);
  }

  private folder(subject: Subject): string {
    if (!validSubjectId(subject.kind, subject.id)) throw new Error(`Invalid ${subject.kind} ID: ${subject.id}`);
    return join(this.directory, subjectFolder(subject.kind), subject.id);
  }
}

async function readSummaryHeader(path: string, sha: string): Promise<CommitSummary | undefined> {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return headerSummary(buffer.toString('utf8', 0, bytesRead), sha);
  } finally {
    await file.close();
  }
}

/** The summary row a saved report keeps on its first line, unless it has none or it needs recalculating. */
export function headerSummary(text: string, sha: string): CommitSummary | undefined {
  const end = text.indexOf('\n');
  if (end < 0) return undefined;
  const first = text.slice(0, end);
  if (!summaryHeaders.some(start => first.startsWith(start)) || !first.endsWith(',')) return undefined;
  const envelope: unknown = JSON.parse(first.slice(0, -1) + '}');
  if (!isRecord(envelope) || !validateSummaryRow(envelope.summary) || envelope.summary.sha !== sha
    || !envelope.summary.revision || envelope.summary.detail !== undefined) throw new Error(`Invalid report summary: ${sha}`);
  return needsMaintainabilityRefresh(envelope.summary) ? undefined : envelope.summary;
}

function subjectFolder(kind: Subject['kind']): string {
  return kind === 'commit' ? 'commits' : 'working-trees';
}
