import type { Finding } from '@repometry/core/internal/model/finding.js';
import type { Report } from '@repometry/core/internal/model/report.js';
import type { DirectoryMetrics, Metrics } from './file-metrics-model.js';
import type { WireLineCoverage } from './inspection-coverage.js';
import { compareInspectionPaths } from './inspection-path-index.js';
import type { ComplexFunction } from './public-history-model.js';

export type InspectionRecords = Readonly<Record<string, unknown>>;

/** Detail schema versions: 3 derives directories, 4 changes single fields and compacts coverage, 5 keeps lists in path rows. */
export type InspectionRecordVersion = 2 | 3 | 4 | 5;

export type FileFinding = Omit<Finding, 'path' | 'related'> & {
  readonly related?: readonly (Omit<NonNullable<Finding['related']>[number], 'path'> & { readonly path: number })[];
};
export type DiagnosticRow = Omit<Report['diagnostics'][number], 'path'>;
type FunctionRow = readonly [name: string, line: number | null, complexity: number];
export type DirectoryValues = Omit<DirectoryMetrics, 'path'>;
export type DirectoryOverride = {
  readonly values: Partial<DirectoryValues>;
  readonly removed?: readonly (keyof DirectoryValues)[];
};
/** One run of a list's consecutive rows at one path: its length, then the path of the next run unless it is the last. */
export type RunLink = [count: number] | [count: number, next: number];
export type PathRecord = {
  m?: Omit<Metrics, 'path'>;
  d?: DirectoryValues | DirectoryOverride;
  f?: FunctionRow[];
  x?: FileFinding[];
  c?: WireLineCoverage;
  g?: DiagnosticRow[];
  go?: RunLink[];
  xo?: RunLink[];
};
export type FindingRun = [position: number, count: number];

export function isInspectionRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isInspectionPathKey(key: string): boolean {
  return /^(?:-1|0|[1-9][0-9]*)$/.test(key);
}

export function orderInspectionFunctions(left: ComplexFunction, right: ComplexFunction): number {
  return right.complexity - left.complexity || compareInspectionPaths(left.path, right.path) || (left.line ?? 0) - (right.line ?? 0);
}
