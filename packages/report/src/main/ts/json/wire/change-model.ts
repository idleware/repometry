import type { FileLineChange } from '@repometry/core/internal/model/changes.js';
import type { FileCoverage } from '@repometry/core/internal/model/diff-coverage.js';
import type { IssueEffect, PullReview, ReviewedIssue } from '@repometry/core/internal/model/pull-review.js';
import type { FileMetricsReport } from './file-metrics-model.js';

export type { LineRange } from '@repometry/core/internal/model/changes.js';
export type { IssueEffect, PullReview, ReviewedIssue } from '@repometry/core/internal/model/pull-review.js';

export const changeSchema = 'urn:repometry:schema:viewer-change:1';

export interface ChangedFile extends Omit<FileLineChange, 'hunks'> {
  readonly coverage: Pick<FileCoverage, 'covered' | 'total'> | null;
  /** Indexes into `ViewerChange.languages`: the head inspection's language of `path`, the base's of `previous`. */
  readonly language?: number;
  readonly previousLanguage?: number;
}

export interface ChangeFindingCount {
  readonly effect: Exclude<IssueEffect, 'touched'>;
  readonly total: number;
  readonly levels: readonly ReviewedIssue['finding']['level'][];
}

export interface ChangeFindingSummary {
  readonly maintainability: readonly ChangeFindingCount[];
  readonly security: readonly ChangeFindingCount[];
  readonly legal: readonly ChangeFindingCount[];
  readonly debt: PullReview['debt'];
}

export interface ViewerChange {
  readonly schema: typeof changeSchema;
  readonly review: PullReview;
  readonly reason: string;
  readonly findings: ChangeFindingSummary;
  readonly files: readonly ChangedFile[];
  /** The head inspection's languages as the viewer gets them, then those only the base inspection has. */
  readonly languages?: FileMetricsReport['languages'];
}

export function validViewerChange(value: unknown): value is ViewerChange {
  if (!record(value) || value.schema !== changeSchema || typeof value.reason !== 'string' || !record(value.review) || !Array.isArray(value.files)) return false;
  const { review, files, findings } = value;
  return validLanguages(value.languages, files) && validReview(review, files.length) && validFindings(findings) && files.every(validFile);
}

const verdicts: readonly unknown[] = ['passed', 'failed', 'unmeasured'];

function validReview(review: Record<string, unknown>, changedFiles: number): boolean {
  if (review.schema !== 'urn:repometry:schema:pull-review:2' || review.changedFiles !== changedFiles || !verdicts.includes(review.verdict)) return false;
  if (!validRevision(review.mergeBase) || !validRevision(review.head) || typeof review.base !== 'string') return false;
  return [review.issues, review.notes, review.unmeasured].every(Array.isArray) && record(review.issueGate)
    && record(review.coverage) && Array.isArray(review.coverage.unmapped);
}

function validFindings(findings: unknown): boolean {
  return record(findings) && record(findings.debt) && [findings.maintainability, findings.security, findings.legal].every(Array.isArray);
}

/** A file has a path, a previous path, or both. */
function validFile(file: unknown): boolean {
  if (!record(file) || (file.path === null && file.previous === null)) return false;
  return nullableString(file.path) && nullableString(file.previous) && Array.isArray(file.added) && Array.isArray(file.removed);
}

function nullableString(value: unknown): boolean {
  return value === null || typeof value === 'string';
}

function validLanguages(languages: unknown, files: readonly unknown[]): boolean {
  if (languages !== undefined && !Array.isArray(languages)) return false;
  const count = languages?.length ?? 0;
  const index = (value: unknown) => value === undefined || Number.isInteger(value) && (value as number) >= 0 && (value as number) < count;
  return (languages ?? []).every(item => record(item) && typeof item.id === 'string' && item.id !== '' && typeof item.analysed === 'boolean')
    && files.every(file => record(file) && index(file.language) && index(file.previousLanguage));
}

function validRevision(value: unknown): boolean {
  return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
