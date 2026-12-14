import type { Measurement } from '@repometry/core/internal/model/measurement.js';
import type { StructureMeasure } from '@repometry/core/internal/model/code-structure.js';
import { canonicalMetricId, definitions } from '@repometry/core/internal/model/measurement.js';
import type { Report } from '@repometry/core/internal/model/report.js';

const structureMetricIds: Partial<Record<StructureMeasure, string>> = {
  functions: definitions.functions, cyclomaticComplexity: definitions.complexity,
  cognitiveComplexity: definitions.cognitiveComplexity, classes: definitions.classes,
  commentLines: definitions.comments, codeLines: definitions.codeLines, duplication: definitions.duplicatedLines,
};

export function indexMeasurements(measurements: readonly Measurement[], inventory: NonNullable<Report['pluginData']>['inventory']) {
  const rows = new Map<string, Measurement[]>();
  for (const row of measurements) {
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
  for (const file of inventory ?? []) {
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

  return { rows, located, isAvailable };
}

export function unavailableStructureMetrics({ analysed, unmeasured = [] }:
  { readonly analysed: boolean; readonly unmeasured?: readonly StructureMeasure[] }): string[] {
  const metrics = unmeasured.flatMap(measure => structureMetricIds[measure] ?? []);
  if (!analysed && unmeasured.length) metrics.push(definitions.lines);
  return metrics;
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
