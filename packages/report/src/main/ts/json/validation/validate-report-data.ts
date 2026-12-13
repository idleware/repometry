import { isMetricDescriptor } from '@repometry/core/internal/engine/manifest.js';
import { isFinding } from '@repometry/core/internal/model/finding.js';
import { canonicalMetricId } from '@repometry/core/internal/model/measurement.js';
import { dependencyAdvisoryRecords, reportAdvisories, reportAdvisoryRecords } from '@repometry/core/internal/model/dependency-advisory.js';
import { isProjectMetadata } from '@repometry/core/internal/model/project-metadata.js';
import { lcovLines } from '@repometry/core/internal/model/line-coverage.js';
import { readLanguageSyntax, savedLanguageSyntax } from '@repometry/core/internal/model/saved-language-syntax.js';
import type { Measurement } from '@repometry/core/internal/model/measurement.js';
import type { Report } from '@repometry/core/internal/model/report.js';

export function readValidatedReport(value: Report, unchecked?: readonly (readonly Measurement[])[]): Report {
  if (value.project !== undefined && !isProjectMetadata(value.project)) throw new Error('Invalid report: invalid project metadata');
  const definitionIds = Object.keys(value.definitions);
  if (new Set(definitionIds.map(canonicalMetricId)).size !== definitionIds.length) {
    throw new Error('Invalid report: the same measurement uses multiple IDs');
  }
  if (value.pluginData) {
    validateMetricCatalog(value.pluginData);
    validateProducts(value.pluginData.products);
  }
  validateScope(value.scope);
  validateFindings(value);
  for (const group of unchecked ?? [value.measurements]) validateMeasurements(value.definitions, group);
  return value;
}

type ReportPluginData = NonNullable<Report['pluginData']>;

function validateMetricCatalog({ metrics, measured, privateMetrics }: ReportPluginData): void {
  const ids = new Set(metrics.map(metric => metric.id));
  if (new Set([...ids].map(canonicalMetricId)).size !== metrics.length || !metrics.every(isMetricDescriptor)
    || [...measured, ...privateMetrics ?? []].some(id => !ids.has(id))) throw new Error('Invalid report: inconsistent metric catalog');
}

function validateProducts(products: ReportPluginData['products']): void {
  if (dependencyAdvisoryRecords.id in products) validateAdvisoryRecords(products);
  if (savedLanguageSyntax in products && !readLanguageSyntax(products)) {
    throw new Error('Invalid report: invalid language syntax');
  }
  const lines = products[lcovLines.id];
  if (lines && !lcovLines.accepts(lines[0]?.value)) throw new Error('Invalid report: LCOV line ranges must be sorted and merged');
}

function validateAdvisoryRecords(products: ReportPluginData['products']): void {
  const records = reportAdvisoryRecords(products);
  const scan = reportAdvisories(products);
  const linked = new Set(scan?.state === 'checked' ? scan.links.flatMap(({ ids }) => ids) : []);
  if (!records || !scan || records.length !== linked.size || records.some(record => !linked.has(record.id) || record.withdrawn)) {
    throw new Error('Invalid report: inconsistent advisory records');
  }
}

function validateFindings({ findings, ignoredFindings, appliedConfig }: Report): void {
  if (findings?.some(finding => !isFinding(finding))) throw new Error('Invalid report: inconsistent finding location');
  const ignore = appliedConfig.findingIgnore;
  if (ignoredFindings?.some(({ finding, matchedRule, reason }) => !isFinding(finding)
    || (matchedRule === undefined ? !reason?.trim() : !Array.isArray(ignore) || matchedRule >= ignore.length))) throw new Error('Invalid report: inconsistent ignored finding');
}

function validateMeasurements(definitions: Report['definitions'], group: readonly Measurement[]): void {
  for (const item of group) {
    if (!Object.hasOwn(definitions, item.definition)) throw new Error(`Unknown measurement definition: ${item.definition}`);
    if (item.covered === undefined || item.total === undefined) continue;
    if (item.covered > item.total || item.value !== (item.total === 0 ? null : item.covered / item.total)) {
      throw new Error('Invalid report: inconsistent coverage counts');
    }
  }
}

function validateScope({ files, parsed, recovered = 0 }: Report['scope']): void {
  if (parsed > files) throw new Error('Invalid report: parsed count exceeds source count');
  if (recovered > parsed) throw new Error('Invalid report: recovered count exceeds parsed count');
}
