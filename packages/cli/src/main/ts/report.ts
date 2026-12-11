export {
  readReport, reportSchema, validateSummary, type Diagnostic, type Report, type ReportReader, type ReportStore
} from '@repometry/report/internal/inspection.js';
export type { ReportWriter } from '@repometry/core/internal/ports/report.js';
export { LocalReportStore } from '@repometry/report/internal/store.js';
export { GitReportReader } from './api/git/git-reader.js';
export {
  type PublicHistoryEntry, type CommitSummary, type RepositorySummary, type SourceLocator, type FileMetricsReport,
  summarySchema, fileMetricsSchema
} from '@repometry/report/internal/wire.js';
export { fileMetrics } from '@repometry/report/internal/projections.js';
export { coverageGrade, qualitySummary } from '@repometry/core/internal/model/quality-summary.js';
export type { Grade, QualitySummary } from '@repometry/core/internal/model/quality-summary.js';
export { diffCoverageSchema } from '@repometry/core/internal/usecases/diff-coverage.js';
export type { DiffCoverageReport } from '@repometry/core/internal/usecases/diff-coverage.js';
export { pullReviewSchema } from '@repometry/core/internal/model/pull-review.js';
export type { IssueEffect, PullReview, ReviewedIssue, ReviewReason } from '@repometry/core/internal/model/pull-review.js';
export type { IgnoredFinding } from '@repometry/core/internal/model/finding-ignore.js';
export type { Subject } from '@repometry/core/internal/model/snapshot.js';
