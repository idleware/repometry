import { lstat, open, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Subject } from '@repometry/core/internal/model/snapshot.js';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import { commitSummary, needsMaintainabilityRefresh, orderSummaries, repositorySummary } from '../projections/commit-summary.js';
import { dependencyCounts, needsDependencyCountRefresh } from '../projections/dependencies.js';
import { reportRevision, validSubjectId, type Report } from '../validation/report.js';
import { validateSummaryRow } from '../validation/summary-validation.js';
import { compactJsonSchema } from '../wire/compact-json.js';
import { summarySchema, type CommitSummary, type DependencyCounts } from '../wire/summary-model.js';
import { checkDirectory, hasCode } from './directory.js';
import { replaceFile } from './replace-file.js';
import { legacyStoredReportSchema, storedReportSchema, treeStoreSchema } from './report-tree.js';

// Reports saved before objects carried the same summary header under the compact JSON schema.
const summaryHeaders = [storedReportSchema, treeStoreSchema, legacyStoredReportSchema, compactJsonSchema].map(schema => `{"schema":"${schema}","summary":`);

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

/** `unchecked` while a report header cannot be read: there is no summary to compare summary.json with. */
export type SummaryState = 'current' | 'stale' | 'unchecked';

/** Reads commit summaries and keeps an index in sync with the published reports. */
export class LocalSummaryIndex {
  private readonly dependencyHeaders = new Map<string, { readonly revision: string; readonly counts: DependencyCounts | undefined }>();

  constructor(private readonly directory: string, private readonly readReport: (subject: Subject) => Promise<Report>,
    private readonly readSummaries: () => Promise<readonly CommitSummary[]>) {}

  async list(): Promise<readonly CommitSummary[]> {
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
    if (row === undefined) return commitSummary(await this.readReport(subject));
    if (!needsDependencyCountRefresh(row) || row.revision === undefined) {
      this.dependencyHeaders.delete(subject.id);
      return row;
    }
    // Older headers may lack counts or show zero direct dependencies when directness was unrecorded.
    const cached = this.dependencyHeaders.get(subject.id);
    if (cached?.revision === row.revision) return cached.counts ? { ...row, dependencies: cached.counts } : row;
    const report = await this.readReport(subject);
    const summary = reportRevision(report) === row.revision ? row : commitSummary(report);
    const counts = dependencyCounts(report);
    if (summary.revision !== undefined) this.dependencyHeaders.set(subject.id, { revision: summary.revision, counts });
    return counts ? { ...summary, dependencies: counts } : summary;
  }

  /** Whether summary.json matches the reports. With `broken`, a report known to be damaged may keep them from being read. */
  async state(broken: boolean): Promise<SummaryState> {
    const rows = await (broken ? this.readSummaries().catch(() => undefined) : this.readSummaries());
    if (rows === undefined) return 'unchecked';
    let stale: boolean;
    try {
      stale = await readFile(join(this.directory, 'summary.json'), 'utf8') !== `${JSON.stringify(repositorySummary(rows))}\n`;
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error;
      stale = rows.length > 0;
    }
    return stale ? 'stale' : 'current';
  }

  /** A summary.json that is not a Repometry summary is left alone, unless `replace` says the caller owns it. */
  async refresh(replace = false): Promise<void> {
    if (!replace) await this.checkExisting(join(this.directory, 'summary.json'));
    for (let attempt = 0; attempt < 8; attempt++) {
      const commits = await this.readSummaries();
      await replaceFile(this.directory, 'summary.json', `${JSON.stringify(repositorySummary(commits))}\n`);
      if (isDeepStrictEqual(commits, await this.readSummaries())) return;
    }
    throw new Error('Reports kept changing during summary publication. The inspection is saved and the summary can be refreshed by retrying.');
  }

  private async checkExisting(path: string): Promise<void> {
    let text: string;
    try {
      if (!(await lstat(path)).isFile()) throw new Error('Expected a regular summary.json file');
      text = await readFile(path, 'utf8');
    } catch (error) {
      if (hasCode(error, 'ENOENT')) return;
      throw error;
    }
    let current: unknown;
    try {
      current = JSON.parse(text);
    } catch {
      current = undefined;
    }
    if (!isRecord(current) || current.schema !== summarySchema) throw new Error('Existing summary.json is not a Repometry summary');
  }
}
