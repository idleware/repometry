import type { LineChanges } from '@repometry/core/internal/model/changes.js';
import type { FileCoverage } from '@repometry/core/internal/model/diff-coverage.js';
import type { PullReview, ReviewedIssue } from '@repometry/core/internal/model/pull-review.js';
import { reviewFindingCategory } from '@repometry/core/internal/usecases/review-digest.js';
import { debtEffect } from '@repometry/core/internal/usecases/review-effect.js';
import { changeSchema } from '../wire/change-model.js';
import type { ChangeFindingCount, ViewerChange } from '../wire/change-model.js';

export function viewerChange(review: PullReview, reason: string, changes: LineChanges, files: readonly FileCoverage[]): ViewerChange {
  const coverage = new Map(files.map(({ path, covered, total }) => [path, { covered, total }]));
  const maintainability = review.issues.filter(({ finding }) => reviewFindingCategory(finding.category) === 'maintainability');
  const security = review.issues.filter(({ finding }) => reviewFindingCategory(finding.category) === 'security');
  const legal = review.issues.filter(({ finding }) => finding.category === 'legal');
  return { schema: changeSchema, review, reason, findings: { maintainability: counts(maintainability), security: counts(security),
    legal: counts(legal), debt: debtEffect(maintainability) }, files: changes.files.map(({ path, previous, added, removed, whole }) =>
    ({ path, previous, added, removed, whole, coverage: path === null ? null : coverage.get(path) ?? null })) };
}

function counts(issues: readonly ReviewedIssue[]): readonly ChangeFindingCount[] {
  return (['new', 'worsened', 'improved'] as const).flatMap(effect => {
    const matching = issues.filter(issue => issue.effect === effect);
    return matching.length ? [{ effect, total: matching.length, levels: [...new Set(matching.map(({ finding }) => finding.level))] }] : [];
  });
}
