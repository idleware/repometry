import type { FileMetricsReport, Metrics } from './file-metrics-model.js';
import { compareInspectionPaths } from './inspection-path-index.js';

export function inspectionHotspots(files: readonly Metrics[]): FileMetricsReport['hotspots'] {
  const complexity = files.filter(entry => entry.complexity?.maximum != null)
    .sort((left, right) => right.complexity!.maximum! - left.complexity!.maximum!
      || right.complexity!.sum - left.complexity!.sum || compareInspectionPaths(left.path, right.path))
    .map(entry => entry.path);
  const missedLines = ranked(files, ({ lineCoverage }) => lineCoverage && lineCoverage.covered < lineCoverage.total
    ? lineCoverage.total - lineCoverage.covered : undefined) ?? [];
  const cognitive = ranked(files, entry => entry.quality?.cognitiveComplexity);
  const duplication = ranked(files, entry => entry.quality?.duplication?.duplicatedLines);
  const churn = ranked(files, entry => entry.quality?.churn);
  return { complexity, missedLines, ...(cognitive === undefined ? {} : { cognitive }),
    ...(duplication === undefined ? {} : { duplication }), ...(churn === undefined ? {} : { churn }) };
}

function ranked(files: readonly Metrics[], score: (entry: Metrics) => number | undefined): string[] | undefined {
  const entries = files.flatMap(entry => {
    const value = score(entry);
    return value === undefined ? [] : [{ entry, value }];
  });
  if (entries.length === 0) return undefined;
  return entries.filter(({ value }) => value > 0)
    .sort((left, right) => right.value - left.value || compareInspectionPaths(left.entry.path, right.entry.path))
    .map(({ entry }) => entry.path);
}
