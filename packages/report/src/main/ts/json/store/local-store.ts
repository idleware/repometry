import { lstat, mkdir, open, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { digest } from '@repometry/core/internal/model/snapshot.js';
import type { Subject } from '@repometry/core/internal/model/snapshot.js';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import { dependencyCounts, needsDependencyCountRefresh } from '../projections/dependencies.js';
import { commitSummary, needsMaintainabilityRefresh, orderSummaries, repositorySummary } from '../projections/commit-summary.js';
import { summarySchema } from '../wire/summary-model.js';
import type { CommitSummary, DependencyCounts } from '../wire/summary-model.js';
import { compactJsonSchema } from '../wire/compact-json.js';
import { compareReports, readReport, readStoredReport, reportRevision, reportSchema, validSubjectId } from '../validation/report.js';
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
import { ObjectCache, objectBucket, legacyStoredReportSchema, storedReportSchema, treeStoreSchema } from './report-tree.js';
import type { ObjectSource } from './report-tree.js';
import { checkedCommitSummary, checkedReportObjects, prepareMeasurements } from './report-verification.js';
import { missingObjects, objectBuckets, savingRange } from './range-save-session.js';

export { rangeSaveSession } from './range-save-session.js';

const headerStart = `{"schema":"${storedReportSchema}"`;
// Reports saved before objects carried the same summary header under the compact JSON schema.
const summaryHeaders = [storedReportSchema, treeStoreSchema, legacyStoredReportSchema, compactJsonSchema].map(schema => `{"schema":"${schema}","summary":`);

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
    const cache = new ObjectCache(16 * 1024 * 1024, true);
    const objects = this.objects.source(cache);
    const verified = new Set<string>();
    const verifiedMeasurements = new WeakMap<readonly unknown[], string>();
    const open: ExportReportReader['open'] = async subject => {
      const text = await this.text(subject);
      return {
        contents: digest(text),
        read: async () => {
          let revision = '';
          let contentAddressed = true;
          const ids = new Set<string>();
          const report = await readStoredReport(text, subject, {
            rowsWithPath: objects.rowsWithPath,
            async read(wanted, verify) {
              const values = await objects.read(wanted, verify);
              if (!verify) contentAddressed = false;
              for (const id of wanted) ids.add(id);
              return values;
            },
          }, value => { revision = value; }, verifiedMeasurements);
          if (contentAddressed) for (const id of ids) verified.add(id);
          return { report, revision, ...(contentAddressed ? { objects: [...ids] } : {}) };
        },
      };
    };
    return {
      directory: this.directory,
      releaseDecodedObjects: () => cache.clear(),
      ordered: subjects => this.exportOrder(subjects),
      open,
      read: async subject => {
        const input = await open(subject);
        return { ...await input.read(), contents: input.contents };
      },
      verifyObjects: async ids => {
        // Several inspections share the same immutable objects. Verify their bytes once in this export.
        const pending = ids.filter(id => !verified.has(id));
        await this.objects.verify(pending);
        for (const id of pending) verified.add(id);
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
