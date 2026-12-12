import {
  isRecord, type DataContract, type MetricDescriptor, pluginManifestSchema, type BundledManifest,
  comparePaths, coverageMeasurements, coverageMetricKinds as kinds, type CoverageRow, measurements,
  type Measurement, lcovLines, type FileLineCoverage, type HitRun,
  type LineCoverage, lcovInput, type CoverageInput,
} from '@repometry/core/internal/inspection-plugin.js';
import { mapCoverage } from './lcov-records.js';

export { mapCoverage };

interface CoverageResult {
  readonly measurements: readonly Measurement[];
  readonly gaps: readonly { readonly path: string; readonly reason: string }[];
  readonly lineCoverage: LineCoverage;
}

const coverageResult: DataContract<CoverageResult> = {
  id: 'repometry.coverage-result/v1',
  accepts: (value): value is CoverageResult => isRecord(value) && measurements.accepts(value.measurements)
    && Array.isArray(value.gaps) && value.gaps.every(gap => isRecord(gap) && typeof gap.path === 'string' && typeof gap.reason === 'string')
    && lcovLines.accepts(value.lineCoverage),
};

const [lineMetrics, branchMetrics, functionMetrics] = kinds;

export const createCoverage = (valueSchema: Readonly<Record<string, unknown>>): BundledManifest => ({
  schema: pluginManifestSchema,
  id: 'lcov',
  category: 'coverage',
  version: '1.2.0',
  create(): ReturnType<BundledManifest['create']> {
    return {
      produces: [{ contract: coverageResult.id, persistence: 'report',
        metrics: kinds.flatMap<MetricDescriptor>(({ ids: [id, of, over], labels }) => [
          { id, label: labels[0], unit: 'ratio', scope: 'file', aggregate: 'sum', better: 'higher',
            ratio: { of, over }, bands: [0.6, 0.7, 0.8, 0.9], group: 'Coverage' },
          { id: of, label: labels[1], unit: 'count', scope: 'file', aggregate: 'sum', better: 'higher', group: 'Coverage' },
          { id: over, label: labels[2], unit: 'count', scope: 'file', aggregate: 'sum', better: 'none', group: 'Coverage' },
        ]) }, { contract: lcovLines.id, persistence: 'report',
        valueSchema }],
      operations: [{
        id: 'import',
        role: 'inspection',
        inputs: { report: lcovInput },
        output: coverageResult,
        execute(inputs) {
          const result = importCoverage(inputs.read('report', lcovInput));
          for (const { path, reason } of result.gaps) inputs.emitDiagnostic?.(reason, path);
          return result;
        },
      }, {
        id: 'lines',
        role: 'inspection',
        inputs: { coverage: coverageResult },
        output: lcovLines,
        execute: inputs => inputs.read('coverage', coverageResult).lineCoverage,
      }],
    };
  },
});

function importCoverage(input: CoverageInput): CoverageResult {
  const { files, branches, functions, functionCalls, gaps } = mapCoverage(input);
  const lineCoverage: [string, FileLineCoverage][] = [];
  const lines = hitRows(files, gaps, lineMetrics, (path, hits) => {
    const hitLines: number[] = [], missedLines: number[] = [];
    for (const [line, hit] of hits) (hit ? hitLines : missedLines).push(line);
    const lastLine = input.sourceLines.get(path)!;
    const classified = input.codeLines?.get(path);
    const partialHits = partiallyCoveredLines(branches.get(path), lastLine, classified);
    const partial = mergedRanges([...partialHits.keys()]);
    const calls = functionCalls.get(path);
    const bodies = input.functionBodies?.get(path);
    if (hits.size || partial.length || calls !== undefined) {
      // A BRDA-only partial line has at least as many hits as its most frequently taken branch.
      const measured = new Map([...partialHits, ...hits]);
      lineCoverage.push([path, { covered: mergedRanges(hitLines), uncovered: mergedRanges(missedLines),
        ...(partial.length ? { partial } : {}), hits: mergedHits(measured),
        ...(calls === undefined ? {} : { functionCalls: calls }), ...(bodies === undefined ? {} : { functionBodies: bodies }) }]);
    }
    return hitLines.length;
  });
  const metrics = [...lines, ...hitRows(branches, gaps, branchMetrics), ...hitRows(functions, gaps, functionMetrics)];
  return { measurements: metrics, lineCoverage: Object.fromEntries(lineCoverage),
    gaps: [...gaps].sort(([left], [right]) => comparePaths(left, right)).map(([path, reason]) => ({ path, reason })) };
}

function partiallyCoveredLines(branches: ReadonlyMap<string, number> | undefined, lastLine: number,
  codeLines?: ReadonlySet<number>): Map<number, number> {
  const taken = new Map<number, number>();
  const missed = new Set<number>();
  for (const [branch, count] of branches ?? []) {
    const line = Number(branch.slice(0, branch.indexOf(',')));
    if (line > lastLine || (codeLines && !codeLines.has(line))) continue;
    if (count === 0) missed.add(line);
    else taken.set(line, Math.max(taken.get(line) ?? 0, count));
  }
  return new Map([...taken].filter(([line]) => missed.has(line)));
}

function mergedRanges(lines: number[]): readonly (readonly [number, number])[] {
  const ranges: [number, number][] = [];
  for (const line of lines.sort((left, right) => left - right)) {
    const previous = ranges.at(-1);
    if (previous && previous[1] + 1 === line) previous[1] = line;
    else ranges.push([line, line]);
  }
  return ranges;
}

function mergedHits(hits: ReadonlyMap<number, number>): readonly HitRun[] {
  const runs: [number, number, number][] = [];
  for (const [line, count] of [...hits].sort(([left], [right]) => left - right)) {
    const previous = runs.at(-1);
    if (previous && previous[1] + 1 === line && previous[2] === count) previous[1] = line;
    else runs.push([line, line, count]);
  }
  return runs;
}

/** Per-file and repository ratios with their counts, for a kind the LCOV reports; nothing when it reports none. */
function hitRows<Key>(files: ReadonlyMap<string, ReadonlyMap<Key, number>>, gaps: ReadonlyMap<string, string>,
  kind: (typeof kinds)[number], coveredCount?: (path: string, hits: ReadonlyMap<Key, number>) => number): Measurement[] {
  const rows: CoverageRow[] = [];
  for (const [path, hits] of [...files].sort(([left], [right]) => comparePaths(left, right))) {
    if (gaps.has(path) || (!hits.size && !kind.includeEmpty)) continue;
    let covered = 0;
    if (coveredCount) covered = coveredCount(path, hits);
    else for (const hit of hits.values()) if (hit) covered++;
    rows.push({ path, covered, total: hits.size });
  }
  return coverageMeasurements(rows, kind);
}
