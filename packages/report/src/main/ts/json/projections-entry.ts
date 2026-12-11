export { codeQuality } from './projections/code-quality.js';
export {
  commitSummary, expandSummaryCatalog, needsMaintainabilityRefresh, orderSummaries, projectCommitSummary,
  repositorySummary, withCommitMetadata, type CommitMetadata, type ReadCommitMetadata
} from './projections/commit-summary.js';
export type { Component } from './projections/components.js';
export { dependencyCounts, dependencyDetails, needsDependencyCountRefresh } from './projections/dependencies.js';
export { fileMetrics } from './projections/file-metrics.js';
export {
  compoundFileTypeId, fallbackIds, fileTypeId, fileTypesByExtension, fileTypesById, languageCatalog
} from './projections/file-types.js';
export { inspectionAsset, inspectionDetails, type InspectionOptions } from './projections/inspection-details.js';
export { metricProjection } from './projections/metric-values.js';
export { viewerChange } from './projections/viewer-change.js';
