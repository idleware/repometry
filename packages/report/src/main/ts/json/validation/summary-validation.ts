import { Ajv2020 } from 'ajv/dist/2020.js';
import metricCatalog from '../../../resources/report/json/metric-catalog-v1.schema.json' with { type: 'json' };
import summaryContract from '../../../resources/report/json/repository-summary-v1.schema.json' with { type: 'json' };
import { validViewerChange } from '../wire/change-model.js';
import { validSummaryBlocks } from '../wire/viewer-summary.js';
import type { ViewerSummary } from '../wire/viewer-summary.js';
import { summarySchema } from '../wire/summary-model.js';
import type { CommitSummary, RepositorySummary } from '../wire/summary-model.js';
import type { MetricDescriptor } from '../wire/summary-model.js';
import { isMetricDescriptor } from '@repometry/core/internal/engine/manifest.js';
import { advisoryDate, advisoryGroups as validAdvisoryGroups } from '@repometry/core/internal/model/dependency-advisory.js';

const validator = new Ajv2020({ schemas: [metricCatalog, summaryContract] });

export const validateSummary = validator.compile<RepositorySummary>(summaryContract);
const rowShape = validator.compile<CommitSummary>({ $ref: `${summarySchema}#/$defs/commit` });

export function validateSummaryIndex(value: unknown): value is RepositorySummary {
  return validateSummary(value) && validCatalog(value.metrics, value.privateMetrics)
    && value.commits.every(row => validRow(row, value.metrics));
}

export function validateExportedSummary(value: unknown): value is ViewerSummary {
  if (!value || typeof value !== 'object') return false;
  const { blocks, change, ...summary } = value as ViewerSummary;
  return validateSummaryIndex(summary) && validSummaryBlocks(blocks, summary.commits.length)
    && (change === undefined || summary.commits.length === 0 && validViewerChange(change));
}

export function validateSummaryRow(value: unknown): value is CommitSummary {
  return rowShape(value) && validRow(value);
}

function validRow(row: CommitSummary, fallback?: readonly MetricDescriptor[]): boolean {
  const { dependencies } = row;
  if (dependencies !== undefined && !validDependencyCounts(dependencies)) return false;
  if (row.recovered !== undefined && !(row.recovered <= row.parsed)) return false;
  return validCatalog(row.metrics, row.privateMetrics) && validPositions(row, fallback);
}

type DependencyCounts = NonNullable<CommitSummary['dependencies']>;

function validDependencyCounts(dependencies: DependencyCounts): boolean {
  const { direct, total, withFindings } = dependencies;
  return (direct === undefined || direct <= total) && withFindings <= total && validAdvisoryCounts(dependencies);
}

function validAdvisoryCounts(counts: DependencyCounts): boolean {
  const { total, vulnerable, advisoryUnchecked, advisoryCheckedAt, advisoryStatus } = counts;
  if (!validAdvisoryDetails(counts)) return false;
  if (advisoryStatus === undefined) return vulnerable === undefined && advisoryUnchecked === undefined && advisoryCheckedAt === undefined;
  if (advisoryUnchecked === undefined || advisoryUnchecked > total) return false;
  if (advisoryStatus === 'not-checked') return vulnerable === undefined && advisoryCheckedAt === undefined;
  return vulnerable !== undefined && vulnerable <= total - advisoryUnchecked && advisoryDate(advisoryCheckedAt);
}

function validAdvisoryDetails({ advisoryStatus, advisoryReason, advisoryGroups, advisoryOutsideGroups, advisoryUnchecked }: DependencyCounts): boolean {
  if (advisoryReason !== undefined && (advisoryStatus !== 'not-checked' || !advisoryReason.trim())) return false;
  if (advisoryGroups !== undefined && (advisoryStatus === undefined || !validAdvisoryGroups(advisoryGroups))) return false;
  if (advisoryOutsideGroups === undefined) return true;
  return advisoryGroups !== undefined && advisoryUnchecked !== undefined && Number.isSafeInteger(advisoryOutsideGroups)
    && advisoryOutsideGroups >= 1 && advisoryOutsideGroups <= advisoryUnchecked;
}

function validCatalog(catalog: readonly MetricDescriptor[] | undefined, privateMetrics: readonly string[] = []): boolean {
  if (catalog && !catalog.every(isMetricDescriptor)) return false;
  const ids = new Set(catalog?.map(metric => metric.id));
  return ids.size === (catalog?.length ?? 0) && privateMetrics.every(id => ids.has(id));
}

function validPositions(row: CommitSummary, fallback?: readonly MetricDescriptor[]): boolean {
  const count = (row.metrics ?? fallback)?.length ?? 0;
  return Object.keys(row.values ?? {}).every(key => Number(key) < count);
}
