import type { LineChanges } from '@repometry/core/internal/model/changes.js';
import type { FileCoverage } from '@repometry/core/internal/model/diff-coverage.js';
import type { LanguageLookup } from '@repometry/core/internal/model/language.js';
import type { PullReview, ReviewedIssue } from '@repometry/core/internal/model/pull-review.js';
import { reviewFindingCategory } from '@repometry/core/internal/usecases/review-digest.js';
import { debtEffect } from '@repometry/core/internal/usecases/review-effect.js';
import type { Report } from '../validation/report.js';
import { changeSchema } from '../wire/change-model.js';
import type { ChangeFindingCount, ViewerChange } from '../wire/change-model.js';
import type { FileMetricsReport } from '../wire/file-metrics-model.js';
import { viewerFileMetrics } from './inspection-details.js';

type Language = NonNullable<FileMetricsReport['languages']>[number];

/** The two inspections a review compares, with the languages the viewer describes them by. */
interface ChangeInspections {
  readonly head: Report;
  readonly base: Report;
  readonly languages?: LanguageLookup;
}

export function viewerChange(review: PullReview, reason: string, changes: LineChanges, files: readonly FileCoverage[],
  inspections?: ChangeInspections): ViewerChange {
  const coverage = new Map(files.map(({ path, covered, total }) => [path, { covered, total }]));
  const maintainability = review.issues.filter(({ finding }) => reviewFindingCategory(finding.category) === 'maintainability');
  const security = review.issues.filter(({ finding }) => reviewFindingCategory(finding.category) === 'security');
  const legal = review.issues.filter(({ finding }) => finding.category === 'legal');
  const languages = inspections && changeLanguages(inspections);
  const changed = changes.files.map(({ path, previous, added, removed, whole }) => {
    const language = languages?.head(path);
    const previousLanguage = languages?.base(previous);
    return { path, previous, added, removed, whole, coverage: path === null ? null : coverage.get(path) ?? null,
      ...(language === undefined ? {} : { language }), ...(previousLanguage === undefined ? {} : { previousLanguage }) };
  });
  return { schema: changeSchema, review, reason, findings: { maintainability: counts(maintainability), security: counts(security),
    legal: counts(legal), debt: debtEffect(maintainability) }, files: changed, ...(languages?.listed.length ? { languages: languages.listed } : {}) };
}

/**
 * The head inspection's languages as the viewer gets them, then the base's that the head lacks; each side's paths point
 * into that one list. The head is read first, so a language both sides have keeps the head's description.
 */
function changeLanguages({ head, base, languages }: ChangeInspections) {
  const listed: Language[] = [];
  const indexes = new Map<string, number>();
  const side = (report: Report) => {
    const { files, languages: named = [] } = viewerFileMetrics(report, languages);
    for (const language of named) if (!indexes.has(language.id)) indexes.set(language.id, listed.push(language) - 1);
    const byPath = new Map(files.flatMap(file => file.language === undefined ? [] : [[file.path, indexes.get(named[file.language]!.id)!] as const]));
    return (path: string | null) => path === null ? undefined : byPath.get(path);
  };
  return { listed, head: side(head), base: side(base) };
}

function counts(issues: readonly ReviewedIssue[]): readonly ChangeFindingCount[] {
  return (['new', 'worsened', 'improved'] as const).flatMap(effect => {
    const matching = issues.filter(issue => issue.effect === effect);
    return matching.length ? [{ effect, total: matching.length, levels: [...new Set(matching.map(({ finding }) => finding.level))] }] : [];
  });
}
