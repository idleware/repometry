import type { Measurement } from '@repometry/core/internal/model/measurement.js';
import type { MetricDescriptor } from '../wire/summary-model.js';

type Aggregation = MetricDescriptor['aggregate'];

export function aggregateRows(candidates: readonly Measurement[], aggregate: Aggregation, path: string | undefined,
  directory: boolean): number | null {
  if (aggregate === 'none' && (path === undefined || directory)) return null;
  const fileTotals = measuredFiles(candidates);
  let selected = 0;
  let value: number | null = null;
  for (const row of candidates) {
    if (row.path === undefined || (row.target !== 'file' && fileTotals?.has(row.path))) continue;
    if (++selected > 1 && aggregate === 'none') return null;
    if (row.value !== null) value = accumulate(aggregate, value, row.value);
  }
  return selected === 0 && aggregate === 'sum' ? 0 : value;
}

/** A file-level measurement already represents the function rows for that file. */
function measuredFiles(candidates: readonly Measurement[]): Set<Measurement['path']> | undefined {
  return candidates.length > 1 && candidates.some(row => row.target !== 'file')
    ? new Set(candidates.filter(row => row.target === 'file').map(row => row.path)) : undefined;
}

function accumulate(aggregate: Aggregation, value: number | null, next: number): number {
  return aggregate === 'sum' ? (value ?? 0) + next : value === null ? next : Math.max(value, next);
}
