import { canonicalMetricId, definitions, type Measurement } from '@repometry/core/internal/model/measurement.js';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import type { PublicHistoryEntry } from '../wire/public-history-model.js';
import type { Report } from '../validation/report.js';
import { unavailableStructureMetrics } from './metric-values.js';

export function historyEntry(report: Report): PublicHistoryEntry {
  const { lines, functions, maxComplexity, lineCoverage } = historyMeasurements(report.measurements);
  const unmeasured = new Set<string>();
  const inventory = report.pluginData?.inventory;
  let allLines = 0;
  for (const file of inventory ?? []) {
    allLines += file.lines ?? 0;
    if (file.unmeasured?.length) for (const id of unavailableStructureMetrics(file)) unmeasured.add(id);
  }
  const measured = (id: string, value: number | null) => unmeasured.has(id) ? null : value;
  const window = report.appliedConfig.churnWindow;
  const endingAt = isRecord(window) && typeof window.endingAt === 'string' ? window.endingAt : '';
  const committedAt = Date.parse(report.committedAt ?? endingAt);
  const generatedAt = Date.parse(report.generatedAt);
  const { files, parsed, recovered } = report.scope;
  return { sha: report.subject.id, generatedAt: Number.isFinite(generatedAt) ? new Date(generatedAt).toISOString() : '',
    ...(Number.isFinite(committedAt) ? { committedAt: new Date(committedAt).toISOString() } : {}), status: report.status,
    files, parsed, ...(recovered ? { recovered } : {}), lines: measured(definitions.lines, lines), ...(inventory ? { allLines } : {}),
    functions: measured(definitions.functions, functions), maxComplexity: measured(definitions.complexity, maxComplexity), lineCoverage };
}

function historyMeasurements(measurements: readonly Measurement[]) {
  let lines: number | null = null;
  let functions: number | null = null;
  let maxComplexity: number | null = null;
  let lineCoverage: PublicHistoryEntry['lineCoverage'] = null;
  for (const item of measurements) {
    if (item.value === null || item.value < 0) continue;
    if (item.target === 'file' && Number.isSafeInteger(item.value)) {
      switch (item.definition) {
        case definitions.lines: lines = (lines ?? 0) + item.value; break;
        case definitions.functions: functions = (functions ?? 0) + item.value; break;
      }
    }
    if (item.target === 'function' && canonicalMetricId(item.definition) === definitions.complexity && Number.isSafeInteger(item.value)) {
      maxComplexity = Math.max(maxComplexity ?? 0, item.value);
    }
    if (item.target === 'repository') lineCoverage = reportLineCoverage(item) ?? lineCoverage;
  }
  return { lines, functions, maxComplexity, lineCoverage };
}

function reportLineCoverage({ definition, covered, total }: Measurement): PublicHistoryEntry['lineCoverage'] {
  return definition === definitions.coverage && covered !== undefined && total !== undefined && total > 0
    ? { covered, total } : null;
}
