import { createRepometry } from './runtime.js';
import type { DiffCoverageRequest, InspectRequest, ReviewRequest } from './runtime.js';
import type { DiffCoverageReport, PullReview, Report } from './report.js';

const { inspect, measureDiffCoverage, review }: {
  inspect(request: InspectRequest): Promise<Report>;
  measureDiffCoverage(request: DiffCoverageRequest): Promise<DiffCoverageReport>;
  review(request: ReviewRequest): Promise<PullReview>;
} = createRepometry();
export { inspect, measureDiffCoverage, review };
export type { InspectRequest, DiffCoverageRequest, ReviewRequest } from './runtime.js';

export { reviewExitCode } from './compose/review.js';
export type { DiffCoveragePorts, DiffCoverageSource } from '@repometry/core/internal/diff-coverage.js';
export type { ReviewOptions } from '@repometry/core/internal/review.js';
export type { FindingInput } from './api/import/finding-import.js';
export type { FindingIgnoreRule as IgnoreEntry } from '@repometry/core/internal/model/ignore-rule.js';
