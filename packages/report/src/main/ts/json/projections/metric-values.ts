import { aggregateRows } from './metric-aggregation.js';
import type { MetricDescriptor, MetricValues } from '../wire/summary-model.js';
import { canonicalMetricId } from '@repometry/core/internal/model/measurement.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import { indexMeasurements } from './metric-index.js';

export { unavailableStructureMetrics } from './metric-index.js';

export function metricProjection(report: Report) {
  const metadata = report.pluginData;
  if (!metadata?.metrics.length) return undefined;
  const measured = new Set(metadata.measured.map(canonicalMetricId));
  const metrics = metadata.metrics.map(canonicalMetricDescriptor).filter(metric => measured.has(metric.id));
  if (metrics.length === 0) return undefined;
  const { rows, located, isAvailable } = indexMeasurements(report.measurements, metadata.inventory);

  function rollup(id: string, aggregate: MetricDescriptor['aggregate'], path: string | undefined, directory: boolean): number | null {
    if (path !== undefined) return aggregateRows(located(id, path, directory), aggregate, path, directory);
    const all = rows.get(id) ?? [];
    const explicit = all.find(row => row.target === 'repository');
    if (explicit !== undefined) return explicit.value;
    // Valid file and function measurements name a path. Avoid copying their rows for the root projection.
    return aggregateRows(all, aggregate, path, directory);
  }

  function values(path?: string, directory = false): MetricValues {
    const result: Record<number, number | null> = {};
    for (const [index, metric] of metrics.entries()) {
      if (path !== undefined && metric.scope === 'repository') continue;
      let value: number | null;
      if (!isAvailable(metric.id, path, directory)) {
        value = null;
      } else if (metric.ratio) {
        const numerator = rollup(metric.ratio.of, 'sum', path, directory);
        const denominator = rollup(metric.ratio.over, 'sum', path, directory);
        value = denominator && numerator !== null ? numerator / denominator : null;
      } else {
        value = rollup(metric.id, metric.aggregate, path, directory);
      }
      if (path === undefined || value !== 0) result[index] = value;
    }
    return result;
  }

  const privateMetrics = metadata.privateMetrics?.map(canonicalMetricId).filter(id => measured.has(id));
  return { catalog: metrics, privateMetrics: privateMetrics?.length ? privateMetrics : undefined, values, isAvailable };
}

export function canonicalMetricDescriptor(metric: MetricDescriptor): MetricDescriptor {
  const id = canonicalMetricId(metric.id);
  if (!metric.ratio) return metric.id === id ? metric : { ...metric, id };
  const { of, over } = metric.ratio;
  const ratio = { of: canonicalMetricId(of), over: canonicalMetricId(over) };
  return metric.id === id && ratio.of === of && ratio.over === over ? metric : { ...metric, id, ratio };
}
