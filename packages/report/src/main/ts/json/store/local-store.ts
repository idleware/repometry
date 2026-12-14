import { lstat, mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Subject } from '@repometry/core/internal/model/snapshot.js';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import type { CommitSummary } from '../wire/summary-model.js';
import { compactJsonSchema } from '../wire/compact-json.js';
import { compareReports, readStoredReport, reportSchema, validSubjectId } from '../validation/report.js';
import type { ExportReportReader, Report, ReportStore } from '../validation/report.js';
import { metaManifest } from '../validation/metabranch.js';
import { checkDirectory, ensureDirectory, hasCode } from './directory.js';
import { localExportReader } from './local-export-reader.js';
import { LocalSummaryIndex, type SummaryState } from './local-summary-header.js';
import { LocalObjectStore } from './object-store.js';
import { replaceFile } from './replace-file.js';
import { readLocalAdvisory, writeLocalAdvisory } from './advisory-files.js';
import { writeLocalRegistryRecord } from './registry-files.js';
import { reportRegistryRecords } from '@repometry/core/internal/model/dependency-registry.js';
import { reportAdvisoryRecords } from '@repometry/core/internal/model/dependency-advisory.js';
import type { AdvisoryRecord } from '@repometry/core/internal/model/dependency-advisory.js';
import { ObjectCache, objectBucket, storedReportSchema, treeStoreSchema } from './report-tree.js';
import type { ObjectSource } from './report-tree.js';
import { checkedCommitSummary, checkedReportObjects, prepareMeasurements } from './report-verification.js';
import { missingObjects, objectBuckets, savingRange } from './range-save-session.js';

export { headerSummary } from './local-summary-header.js';
export { rangeSaveSession } from './range-save-session.js';

const headerStart = `{"schema":"${storedReportSchema}"`;

export class LocalReportStore implements ReportStore {
  readonly objects: LocalObjectStore;
  private readonly cache = new ObjectCache();
  private readonly summaries: LocalSummaryIndex;

  constructor(private readonly directory: string) {
    this.objects = new LocalObjectStore(directory);
    this.summaries = new LocalSummaryIndex(directory, subject => this.read(subject), () => this.listSummaries());
  }

  async save(report: Report, { deferSummary = false } = {}): Promise<void> {
    const session = deferSummary ? savingRange.getStore() : undefined;
    const previous = session?.previous?.directory === this.directory ? session.previous : undefined;
    const { definitions, measured } = prepareMeasurements(report, previous, session !== undefined);
    const base = join(this.directory, subjectFolder(report.subject.kind));
    const folder = this.folder(report.subject);
    await mkdir(this.directory, { mode: 0o700, recursive: true });
    await ensureDirectory(base);
    await ensureDirectory(folder);
    const { stored, objects, runs, byPath } = await checkedReportObjects(report, measured,
      session === undefined ? undefined : previous?.objects ?? new Map());
    const body = JSON.stringify(stored);
    const row = checkedCommitSummary(report, body, measured, runs);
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
    await replaceFile(folder, 'report.json', row ? `${headerStart},"summary":${JSON.stringify(row)},\n${body.slice(1)}\n` : `${headerStart},${body.slice(1)}\n`);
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
    return localExportReader(this.directory, subject => this.text(subject), this.objects);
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
    const verify = stored.schema === storedReportSchema || stored.schema === treeStoreSchema;
    const [profile] = await objects.read([stored.profile], verify);
    return isRecord(profile) && isRecord(profile.appliedConfig) ? profile.appliedConfig : undefined;
  }

  async hasReport(subject: Subject): Promise<boolean> {
    try {
      return (await lstat(join(this.folder(subject), 'report.json'))).isFile();
    } catch (error) {
      if (hasCode(error, 'ENOENT') || hasCode(error, 'ENOTDIR')) return false;
      throw error;
    }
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

  listSummaries(): Promise<readonly CommitSummary[]> {
    return this.summaries.list();
  }

  summaryState(broken: boolean): Promise<SummaryState> {
    return this.summaries.state(broken);
  }

  refreshSummary(replace = false): Promise<void> {
    return this.summaries.refresh(replace);
  }

  private async readWith(subject: Subject, objects: ObjectSource): Promise<Report> {
    return readStoredReport(await this.text(subject), subject, objects);
  }

  private folder(subject: Subject): string {
    if (!validSubjectId(subject.kind, subject.id)) throw new Error(`Invalid ${subject.kind} ID: ${subject.id}`);
    return join(this.directory, subjectFolder(subject.kind), subject.id);
  }
}

function subjectFolder(kind: Subject['kind']): string {
  return kind === 'commit' ? 'commits' : 'working-trees';
}
