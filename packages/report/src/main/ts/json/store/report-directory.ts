import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { comparePaths } from '@repometry/core/internal/model/snapshot.js';
import type { ObjectSource, Row } from './report-objects.js';

export type FileNode = Record<string, Row[][]>;
type Directory = Map<string, Directory | FileNode>;

function checkFileRange(first: number, count: number, length: number): void {
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(count)) throw new Error('Invalid stored report rows');
  if (first < 0 || count < 1 || first + count > length) throw new Error('Invalid stored report rows');
}

function restoreRows(expanded: unknown[], rows: unknown, path: string, shared: ObjectSource['rowsWithPath'],
  groups?: (readonly Row[])[]): void {
  if (!Array.isArray(rows) || !rows.every(isRecord)) throw new Error('Invalid stored report rows');
  if (shared) {
    const restored = shared(rows, path);
    groups?.push(restored);
    for (const row of restored) expanded.push(row);
  } else {
    // Rows from an ordinary read are freshly parsed for this report.
    for (const row of rows as Record<string, unknown>[]) {
      row.path = path;
      expanded.push(row);
    }
  }
}

export function rowExpander(files: ReadonlyMap<string, FileNode>, shared: ObjectSource['rowsWithPath'],
  measurements?: (readonly Row[])[]): (slot: string, entries: unknown) => unknown {
  const ordered = [...files].sort(([left], [right]) => comparePaths(left, right));
  return (slot, entries) => {
    if (!Array.isArray(entries)) return entries;
    const cursors = new Map<number, number>();
    const expanded: unknown[] = [];
    const groups = slot === 'measurements' ? measurements : undefined;
    const inline: Row[] = [];
    for (const entry of entries) {
      if (!Array.isArray(entry)) {
        expanded.push(entry);
        groups && inline.push(entry as Row);
        continue;
      }
      const [first, count] = entry as [number, number];
      checkFileRange(first, count, ordered.length);
      for (let file = first; file < first + count; file++) {
        const [path, node] = ordered[file]!;
        const position = cursors.get(file) ?? 0;
        cursors.set(file, position + 1);
        restoreRows(expanded, node[slot]?.[position], path, shared, groups);
      }
    }
    if (inline.length) groups?.push(inline);
    return expanded;
  };
}

export function directoryOf(paths: readonly string[], nodes: readonly FileNode[]): Directory {
  const root: Directory = new Map();
  paths.forEach((path, position) => {
    const parts = path.split('/');
    const name = parts.pop()!;
    let directory = root;
    for (const part of parts) {
      let child = directory.get(`${part}/`);
      if (!(child instanceof Map)) directory.set(`${part}/`, child = new Map());
      directory = child;
    }
    directory.set(name, nodes[position]!);
  });
  return root;
}

/** Writes a directory as sorted [name, entry] pairs. A file keeps its inventory inline and its other rows in one object. */
export function writeDirectory(directory: Directory, put: (value: unknown, path: string) => string,
  file: (node: FileNode, rows: FileNode, path: string) => string, path: string): string {
  return put([...directory].sort(([a], [b]) => comparePaths(a, b)).map(([name, value]) => {
    if (value instanceof Map) return [name, writeDirectory(value, put, file, path + name)];
    const { inventory, ...rows } = value;
    return [name, { ...(inventory ? { inventory } : {}), ...(Object.keys(rows).length ? { data: file(value, rows, path + name) } : {}) }];
  }), path);
}

function readDirectory(entries: unknown, prefix: string, files: Map<string, FileNode>, next: [string, string][],
  data: [string, string][]): void {
  if (!Array.isArray(entries)) throw new Error('Invalid stored report tree');
  for (const entry of entries) {
    const [name, value] = Array.isArray(entry) ? entry as unknown[] : [];
    if (typeof name !== 'string') throw new Error('Invalid stored report tree');
    const path = prefix + name;
    if (name.endsWith('/')) {
      if (typeof value !== 'string') throw new Error('Invalid stored report tree');
      next.push([path, value]);
      continue;
    }
    readFileEntry(value, path, files, data);
  }
}

function readFileEntry(value: unknown, path: string, files: Map<string, FileNode>, data: [string, string][]): void {
  if (!isRecord(value)) throw new Error('Invalid stored report tree');
  files.set(path, Array.isArray(value.inventory) ? { inventory: value.inventory as Row[][] } : {});
  if (typeof value.data === 'string') data.push([path, value.data]);
}

export async function readTree(root: string, source: ObjectSource, verify: boolean): Promise<Map<string, FileNode>> {
  const files = new Map<string, FileNode>();
  const data: [string, string][] = [];
  let level: [string, string][] = [['', root]];
  while (level.length) {
    const directories = await source.read(level.map(([, id]) => id), verify);
    const next: [string, string][] = [];
    level.forEach(([prefix], position) => readDirectory(directories[position], prefix, files, next, data));
    level = next;
  }
  const loaded = await source.read(data.map(([, id]) => id), verify);
  data.forEach(([path], position) => {
    const rows = loaded[position];
    if (!isRecord(rows)) throw new Error('Invalid stored report file');
    files.set(path, { ...files.get(path), ...rows as FileNode });
  });
  return files;
}
