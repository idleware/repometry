import type { FileNode } from './report-directory.js';
import type { Row } from './report-objects.js';
import type { MeasurementRun } from './saved-measurements.js';

function appendFileRange(entries: unknown[], file: number): void {
  const previous = entries.at(-1);
  if (Array.isArray(previous) && previous[0] + previous[1] === file) previous[1]++;
  else entries.push([file, 1]);
}

/** Moves file rows into their file nodes. Each run of one file's rows becomes a [file, count] range entry. */
export function liftRows(rows: readonly Row[], slot: string, index: ReadonlyMap<string, number>, nodes: FileNode[]): unknown[] {
  const entries: unknown[] = [];
  let last: number | undefined;
  for (const row of rows) {
    const file = typeof row.path === 'string' ? index.get(row.path) : undefined;
    if (file === undefined) {
      entries.push(row);
      last = undefined;
      continue;
    }
    const runs = nodes[file]![slot] ??= [];
    if (file !== last) {
      runs.push([]);
      appendFileRange(entries, file);
      last = file;
    }
    // Keep the key order of the row; the path comes back from the tree.
    runs.at(-1)!.push({ ...row, path: 0 });
  }
  return entries;
}

export function liftMeasurements(rows: readonly Row[], runs: readonly MeasurementRun[], index: ReadonlyMap<string, number>,
  nodes: readonly FileNode[], packed: Map<FileNode, string[]>): unknown[] {
  const entries: unknown[] = [];
  for (const run of runs) {
    const file = run.path === undefined ? undefined : index.get(run.path);
    if (file === undefined) {
      for (let position = run.start; position < run.end; position++) entries.push(rows[position]);
      continue;
    }
    const node = nodes[file]!;
    node.measurements ??= [];
    let frames = packed.get(node);
    if (frames === undefined) packed.set(node, frames = []);
    frames.push(run.packed!);
    appendFileRange(entries, file);
  }
  return entries;
}
