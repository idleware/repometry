import { canonicalMetricId, definitions, type Measurement } from '@repometry/core/internal/model/measurement.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import type { MeasurementRun } from './saved-measurements.js';

/** Remove detail that the existing repository-wide projection would discard. */
export function summaryRows(rows: readonly Measurement[]): readonly Measurement[] {
  if (rows.length === 1) return rows;
  let cognitiveFile = false;
  let peak: Measurement | undefined;
  let ordinaryComplexity = true;
  for (const row of rows) {
    const id = canonicalMetricId(row.definition);
    if (row.target === 'file' && id === definitions.cognitiveComplexity) cognitiveFile = true;
    if (row.target !== 'function' || id !== definitions.complexity) continue;
    if (row.value !== null && (!Number.isSafeInteger(row.value) || row.value < 0)) ordinaryComplexity = false;
    if (peak === undefined || (row.value ?? -1) > (peak.value ?? -1)) peak = row;
  }
  return selectSummaryRows(rows, cognitiveFile, ordinaryComplexity, peak);
}

function selectSummaryRows(rows: readonly Measurement[], cognitiveFile: boolean, ordinaryComplexity: boolean,
  peak: Measurement | undefined): readonly Measurement[] {
  if (!cognitiveFile && (!ordinaryComplexity || peak === undefined)) return rows;
  return rows.filter(row => {
    if (row.target !== 'function') return true;
    const id = canonicalMetricId(row.definition);
    if (id === definitions.complexity) return !ordinaryComplexity || row === peak;
    return id !== definitions.cognitiveComplexity || !cognitiveFile;
  });
}

export function measurementsForSummary(report: Report, runs: readonly MeasurementRun[]): Report {
  // The maximum is sufficient unless a catalog uses the same IDs in a different aggregation.
  const usesDifferentComplexity = report.pluginData?.metrics.some(metric =>
    canonicalMetricId(metric.id) === definitions.complexity && metric.aggregate !== 'max'
    || metric.ratio && [metric.ratio.of, metric.ratio.over].some(id => canonicalMetricId(id) === definitions.complexity));
  if (usesDifferentComplexity) return report;
  const measurements: Measurement[] = [];
  for (const run of runs) {
    for (const row of run.path === undefined ? run.rows : run.summary) measurements.push(row);
  }
  return { ...report, measurements };
}
