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
  if (!validLanguages(value.languages, files)) return false;
  return review.schema === 'urn:repometry:schema:pull-review:2' && validRevision(review.mergeBase) && validRevision(review.head)
    && typeof review.base === 'string' && Array.isArray(review.issues) && record(review.coverage) && record(review.issueGate)
    && Array.isArray(review.notes) && Array.isArray(review.unmeasured) && Array.isArray(review.coverage.unmapped)
    && (review.verdict === 'passed' || review.verdict === 'failed' || review.verdict === 'unmeasured')
    && record(findings) && record(findings.debt)
    && [findings.maintainability, findings.security, findings.legal].every(Array.isArray)
    && files.length === review.changedFiles && files.every(file => record(file) &&
      (typeof file.path === 'string' || file.path === null) && (typeof file.previous === 'string' || file.previous === null)
      && (file.path !== null || file.previous !== null) && Array.isArray(file.added) && Array.isArray(file.removed));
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
