import type { MetricDescriptor, MetricValues } from '../wire/summary-model.js';
import type { Measurement } from '@repometry/core/internal/model/measurement.js';
import type { StructureMeasure } from '@repometry/core/internal/model/code-structure.js';
import { canonicalMetricId, definitions } from '@repometry/core/internal/model/measurement.js';
import type { Report } from '@repometry/core/internal/model/report.js';

const structureMetricIds: Partial<Record<StructureMeasure, string>> = {
  functions: definitions.functions, cyclomaticComplexity: definitions.complexity,
  cognitiveComplexity: definitions.cognitiveComplexity, classes: definitions.classes,
  commentLines: definitions.comments, codeLines: definitions.codeLines, duplication: definitions.duplicatedLines,
};

export function metricProjection(report: Report) {
  const metadata = report.pluginData;
  if (!metadata?.metrics.length) return undefined;
  const measured = new Set(metadata.measured.map(canonicalMetricId));
  const metrics = metadata.metrics.map(canonicalMetricDescriptor).filter(metric => measured.has(metric.id));
  if (metrics.length === 0) return undefined;
  const rows = new Map<string, Measurement[]>();
  for (const row of report.measurements) {
    const id = canonicalMetricId(row.definition);
    const existing = rows.get(id);
    if (existing) existing.push(row);
    else rows.set(id, [row]);
  }

  const foldersByPath = new Map<string, readonly string[]>();
  function folders(path: string): readonly string[] {
    let found = foldersByPath.get(path);
    if (found === undefined) {
      found = ancestors(path);
      foldersByPath.set(path, found);
    }
    return found;
  }

  // Files and the folders that contain them, so a file or folder lookup does not scan every file.
  const unavailable = new Map<string, { files: Set<string>; directories: Set<string> }>();
  for (const file of metadata.inventory ?? []) {
    if (!file.unmeasured?.length) continue;
    for (const id of unavailableStructureMetrics(file)) {
      let paths = unavailable.get(id);
      if (!paths) unavailable.set(id, paths = { files: new Set(), directories: new Set() });
      paths.files.add(file.path);
      for (const directory of folders(file.path)) paths.directories.add(directory);
    }
  }

  function isAvailable(id: string, path?: string, directory = false): boolean {
    const paths = unavailable.get(id);
    if (!paths) return true;
    if (path === undefined) return false;
    return !(directory ? paths.directories : paths.files).has(path);
  }

  // Rows by file and by every folder above it, built once per metric on first use.
  const indexes = new Map<string, { files: Map<string, Measurement[]>; directories: Map<string, Measurement[]> }>();
  function located(id: string, path: string, directory: boolean): readonly Measurement[] {
    let index = indexes.get(id);
    if (!index) {
      indexes.set(id, index = { files: new Map(), directories: new Map() });
      for (const row of rows.get(id) ?? []) {
        if (row.path === undefined) continue;
        append(index.files, row.path, row);
        for (const folder of folders(row.path)) append(index.directories, folder, row);
      }
    }
    return (directory ? index.directories : index.files).get(path) ?? [];
  }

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

export function unavailableStructureMetrics({ analysed, unmeasured = [] }:
  { readonly analysed: boolean; readonly unmeasured?: readonly StructureMeasure[] }): string[] {
  const metrics = unmeasured.flatMap(measure => structureMetricIds[measure] ?? []);
  if (!analysed && unmeasured.length) metrics.push(definitions.lines);
  return metrics;
}

export function canonicalMetricDescriptor(metric: MetricDescriptor): MetricDescriptor {
  const id = canonicalMetricId(metric.id);
  if (!metric.ratio) return metric.id === id ? metric : { ...metric, id };
  const { of, over } = metric.ratio;
  const ratio = { of: canonicalMetricId(of), over: canonicalMetricId(over) };
  return metric.id === id && ratio.of === of && ratio.over === over ? metric : { ...metric, id, ratio };
}

/** The folders above a path, the repository root ('') first. */
function ancestors(path: string): string[] {
  const folders = [''];
  for (let slash = path.indexOf('/'); slash !== -1; slash = path.indexOf('/', slash + 1)) folders.push(path.slice(0, slash));
  return folders;
}

function append<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function aggregateRows(candidates: readonly Measurement[], aggregate: MetricDescriptor['aggregate'], path: string | undefined,
  directory: boolean): number | null {
  if (aggregate === 'none' && (path === undefined || directory)) return null;
  // A file-level measurement already represents the function rows for that file.
  const fileTotals = candidates.length > 1 && candidates.some(row => row.target !== 'file')
    ? new Set(candidates.filter(row => row.target === 'file').map(row => row.path)) : undefined;
  let selected = 0;
  let value: number | null = null;
  for (const row of candidates) {
    if (row.path === undefined) continue;
    if (row.target !== 'file' && fileTotals?.has(row.path)) continue;
    if (++selected > 1 && aggregate === 'none') return null;
    if (row.value === null) continue;
    value = aggregate === 'sum' ? (value ?? 0) + row.value : value === null ? row.value : Math.max(value, row.value);
  }
  return selected === 0 && aggregate === 'sum' ? 0 : value;
}
