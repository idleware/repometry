import type { Complexity, DirectoryMetrics, Maintainability, Metrics, Quality } from './file-metrics-model.js';
import type { MetricDescriptor, MetricValues } from './summary-model.js';

const qualityCounts = ['codeLines', 'commentLines', 'classes', 'cognitiveComplexity', 'churn'] as const;

export function emptyMetrics(path: string): Metrics {
  return { path, lines: null, functions: null, complexity: null, lineCoverage: null, diagnosticCount: 0 };
}

function emptyDirectory(path: string): DirectoryMetrics {
  return { ...emptyMetrics(path), files: 0, sizeMeasuredFiles: 0, coverageMeasuredFiles: 0 };
}

export function entry<T>(entries: Map<string, T>, path: string, create: (path: string) => T): T {
  const existing = entries.get(path);
  if (existing) return existing;
  const created = create(path);
  entries.set(path, created);
  return created;
}

export function rollUpFile(directories: Map<string, DirectoryMetrics>, file: Metrics): void {
  for (const path of parentDirectories(file.path)) addToDirectory(entry(directories, path, emptyDirectory), file);
}

function addToDirectory(directory: DirectoryMetrics, file: Metrics): void {
  directory.files++;
  if (file.lines !== null) directory.sizeMeasuredFiles++;
  directory.lines = sumKnown(directory.lines, file.lines);
  if (file.bytes !== undefined) directory.bytes = plus(directory.bytes, file.bytes);
  directory.functions = sumKnown(directory.functions, file.functions);
  directory.complexity = addComplexity(directory.complexity, file.complexity);
  if (file.lineCoverage) {
    directory.coverageMeasuredFiles++;
    directory.lineCoverage = {
      covered: plus(directory.lineCoverage?.covered, file.lineCoverage.covered),
      total: plus(directory.lineCoverage?.total, file.lineCoverage.total),
    };
  }
  directory.diagnosticCount += file.diagnosticCount;
  if (file.quality) addQuality(quality(directory), file.quality);
}

export function quality(metrics: Metrics): Quality {
  return metrics.quality ??= {};
}

function addQuality(target: Quality, source: Quality): void {
  for (const key of qualityCounts) {
    const value = source[key];
    if (value !== undefined) target[key] = plus(target[key], value);
  }
  if (source.duplication) {
    target.duplication = {
      duplicatedLines: plus(target.duplication?.duplicatedLines, source.duplication.duplicatedLines),
      codeLines: plus(target.duplication?.codeLines, source.duplication.codeLines),
    };
  }
  if (source.maintainability) {
    target.maintainability = addMaintainability(target.maintainability, source.maintainability);
  }
}

export function addMaintainability(left: Maintainability = { smells: 0, effortMinutes: 0 }, right: Maintainability): Maintainability {
  return { smells: left.smells + right.smells, effortMinutes: left.effortMinutes === null || right.effortMinutes === null
    ? null : left.effortMinutes + right.effortMinutes };
}

export function plus(left: number | null | undefined, right: number): number {
  return (left ?? 0) + right;
}

function sumKnown(left: number | null, right: number | null): number | null {
  return right === null ? left : plus(left, right);
}

export function addComplexity(left: Complexity | null, right: Complexity | null): Complexity | null {
  if (!right) return left;
  if (!left) return right;
  const maximum = left.maximum === null ? right.maximum : Math.max(left.maximum, right.maximum ?? left.maximum);
  return { sum: left.sum + right.sum, maximum, measuredFunctions: left.measuredFunctions + right.measuredFunctions };
}

interface MetricRollup {
  sum: number;
  max: number | undefined;
  sawNull: boolean;
}

type Ancestor = { directory: DirectoryMetrics; rollup: Map<number, MetricRollup> };

/** Rebuild the values that follow from file rows. The wire retains exceptions from the original projection. */
export function reconstructDirectories(files: readonly Metrics[], catalog: readonly MetricDescriptor[] = []): Map<string, DirectoryMetrics> {
  const directories = new Map<string, DirectoryMetrics>();
  const rollups = new Map<string, Map<number, MetricRollup>>();
  const ancestors = new Map<string, Ancestor[]>();
  for (const file of files) {
    const parent = file.path.slice(0, Math.max(0, file.path.lastIndexOf('/')));
    let chain = ancestors.get(parent);
    if (!chain) ancestors.set(parent, chain = ancestorChain(file.path, directories, rollups));
    const values = file.values && Object.entries(file.values);
    for (const { directory, rollup } of chain) {
      addToDirectory(directory, file);
      if (values) addFileValues(rollup, values);
    }
  }
  const indexes = new Map(catalog.map(({ id }, index) => [id, index]));
  for (const [path, directory] of directories) {
    const values = directoryValues(catalog, indexes, rollups.get(path));
    if (Object.keys(values).length) directory.values = values;
  }
  return directories;
}

/** The directories above a file, nearest first, each with the rollup of its values. */
function ancestorChain(path: string, directories: Map<string, DirectoryMetrics>,
  rollups: Map<string, Map<number, MetricRollup>>): Ancestor[] {
  const chain: Ancestor[] = [];
  for (const directory of parentDirectories(path)) {
    chain.push({ directory: entry(directories, directory, emptyDirectory), rollup: entry(rollups, directory, emptyRollup) });
  }
  return chain;
}

function emptyRollup(): Map<number, MetricRollup> {
  return new Map();
}

function addFileValues(metrics: Map<number, MetricRollup>, values: readonly [string, number | null][]): void {
  for (const [key, value] of values) {
    const metric = Number(key);
    let total = metrics.get(metric);
    if (!total) metrics.set(metric, total = { sum: 0, max: undefined, sawNull: false });
    if (value === null) total.sawNull = true;
    else {
      total.sum += value;
      total.max = Math.max(total.max ?? value, value);
    }
  }
}

function directoryValues(catalog: readonly MetricDescriptor[], indexes: ReadonlyMap<string, number>,
  rollups: ReadonlyMap<number, MetricRollup> | undefined): MetricValues {
  const values: Record<number, number | null> = {};
  for (const [index, metric] of catalog.entries()) {
    if (metric.scope === 'repository') continue;
    const value = directoryValue(metric, index, indexes, rollups);
    if (value !== 0) values[index] = value;
  }
  return values;
}

function directoryValue(metric: MetricDescriptor, index: number, indexes: ReadonlyMap<string, number>,
  rollups: ReadonlyMap<number, MetricRollup> | undefined): number | null {
  if (metric.ratio) {
    const numerator = sumMetric(rollups?.get(indexes.get(metric.ratio.of) ?? -1));
    const denominator = sumMetric(rollups?.get(indexes.get(metric.ratio.over) ?? -1));
    return denominator && numerator !== null ? numerator / denominator : null;
  }
  if (metric.aggregate === 'sum') return sumMetric(rollups?.get(index));
  return metric.aggregate === 'max' ? rollups?.get(index)?.max ?? null : null;
}

function sumMetric(total: MetricRollup | undefined): number | null {
  if (total?.max !== undefined) return total.sum;
  return total?.sawNull ? null : 0;
}

function* parentDirectories(path: string): Iterable<string> {
  do {
    path = path.slice(0, Math.max(0, path.lastIndexOf('/')));
    yield path;
  } while (path !== '');
}
