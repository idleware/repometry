import {
  pluginManifestSchema, type BundledManifest, type GitChanges, type LineRange, comparePaths,
  lcovInput, type CoverageInput, changesInput, diffCoverageResult, type DiffCoverage,
  type DiffCoverageResult, type FileCoverage,
} from '@repometry/core/internal/inspection-plugin.js';
import { mapCoverage } from './coverage.js';

export type { DiffCoverage } from '@repometry/core/internal/inspection-plugin.js';

export const diffCoverage: BundledManifest = {
  schema: pluginManifestSchema,
  id: 'diff-coverage',
  category: 'coverage',
  version: '1.0.0',
  create() {
    return {
      produces: [{ contract: diffCoverageResult.id, persistence: 'transient' }],
      operations: [{
        id: 'measure',
        role: 'inspection',
        inputs: { changes: changesInput, lcov: lcovInput },
        output: diffCoverageResult,
        execute: inputs => measure(inputs.read('changes', changesInput), inputs.read('lcov', lcovInput)),
      }],
    };
  },
};

function measure(changes: GitChanges, input: CoverageInput): DiffCoverageResult {
  if (changes.files.size === 0 && changes.gaps.size === 0) {
    return { status: 'not-applicable', covered: 0, total: 0, percent: null, files: [], gaps: [], uncovered: [] };
  }
  const lcov = mapCoverage(input);
  const gaps = new Map([...lcov.gaps, ...changes.gaps]);
  const files: FileCoverage[] = [];
  const uncovered: DiffCoverageResult['uncovered'][number][] = [];
  let covered = 0;
  let total = 0;
  for (const [path, ranges] of changes.files) {
    const addedLines = ranges.reduce((sum, range) => sum + range.last - range.first + 1, 0);
    const lines = lcov.files.get(path);
    if (gaps.has(path) || lines === undefined) {
      if (!gaps.has(path)) gaps.set(path, 'Changed file has no coverage record');
      files.push({ path, addedLines, covered: null, total: null });
      continue;
    }
    const file = changedLines(ranges, lines);
    covered += file.covered;
    total += file.total;
    files.push({ path, addedLines, covered: file.covered, total: file.total });
    if (file.missed.length > 0) uncovered.push({ path, lines: file.missed.sort((left, right) => left - right) });
  }
  return {
    status: gaps.size > 0 ? 'partial' : total === 0 ? 'not-applicable' : 'complete',
    covered, total, percent: total === 0 ? null : 100 * covered / total,
    files: files.sort((a, b) => comparePaths(a.path, b.path)),
    gaps: [...gaps].sort(([a], [b]) => comparePaths(a, b)).map(([path, reason]) => ({ path, reason })),
    uncovered: uncovered.sort((left, right) => comparePaths(left.path, right.path)),
  };
}

/** Counts the instrumented lines inside the changed ranges, and lists the ones that were not hit. */
function changedLines(ranges: readonly LineRange[], lines: ReadonlyMap<number, number>) {
  let covered = 0;
  let total = 0;
  const missed: number[] = [];
  for (const [line, hit] of lines) {
    if (!containsLine(ranges, line)) continue;
    total++;
    if (hit) covered++;
    else missed.push(line);
  }
  return { covered, total, missed };
}

function containsLine(ranges: readonly LineRange[], line: number): boolean {
  let lower = 0;
  let upper = ranges.length;
  while (lower < upper) {
    const middle = Math.floor((lower + upper) / 2);
    const { first, last } = ranges[middle]!;
    if (line < first) upper = middle;
    else if (line > last) lower = middle + 1;
    else return true;
  }
  return false;
}
