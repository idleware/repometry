import { definitions } from './measurement.js';
import type { Measurement } from './measurement.js';

export const coverageMetricKinds = [
  { ids: [definitions.coverage, definitions.coveredLines, definitions.coverableLines],
    labels: ['Line coverage', 'Covered lines', 'Measured lines'], includeEmpty: true },
  { ids: [definitions.branchCoverage, definitions.coveredBranches, definitions.coverableBranches],
    labels: ['Branch coverage', 'Covered branches', 'Measured branches'], includeEmpty: false },
  { ids: [definitions.functionCoverage, definitions.coveredFunctions, definitions.coverableFunctions],
    labels: ['Function coverage', 'Covered functions', 'Measured functions'], includeEmpty: false },
] as const;

export interface CoverageRow {
  readonly path: string;
  readonly covered: number;
  readonly total: number;
}

/** Add count and repository measurements from the exact per-file numerator and denominator. */
export function coverageMeasurements(files: readonly CoverageRow[],
  { ids: [ratio, coveredId, totalId], includeEmpty }: (typeof coverageMetricKinds)[number]): Measurement[] {
  let totalCovered = 0;
  let totalCount = 0;
  const rows: Measurement[] = files.map(({ path, covered, total }) => {
    totalCovered += covered;
    totalCount += total;
    return { definition: ratio, target: 'file', path, covered, total, value: total === 0 ? null : covered / total };
  });
  if (totalCount === 0 && !includeEmpty) return [];
  rows.push({ definition: ratio, target: 'repository', covered: totalCovered, total: totalCount,
    value: totalCount === 0 ? null : totalCovered / totalCount });
  return [...rows, ...rows.flatMap(({ target, path, covered, total }): Measurement[] => [
    { definition: coveredId, target, path, value: covered ?? null },
    { definition: totalId, target, path, value: total ?? null },
  ])];
}
