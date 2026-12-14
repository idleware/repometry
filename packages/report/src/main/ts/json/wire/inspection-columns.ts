import { isInspectionRecord } from './inspection-records.js';

/** Values from one column. Group records by shape and store each field together across all rows of that shape. */
export function inspectionColumns(values: unknown[], depth = 0): unknown[] {
  if (values.length < 2 || depth >= 256) return [0, values];
  if (values.every(Array.isArray)) return listColumns(values, depth + 1);
  if (values.every(isInspectionRecord)) return recordColumns(values, depth + 1) ?? [0, values];
  return [0, values];
}

/** Lists of one width up to 16 store each position as a column; other lists store their lengths and one flat column. */
function listColumns(values: unknown[][], depth: number): unknown[] {
  const width = values[0]!.length;
  if (width > 0 && width <= 16 && values.every(value => value.length === width)) {
    return [1, Array.from({ length: width }, (_, index) => inspectionColumns(values.map(value => value[index]), depth))];
  }
  return [2, values.map(value => value.length), inspectionColumns(values.flat(), depth)];
}

/** Records of one shape store a column per key; records of a few shapes store a group per shape. */
function recordColumns(values: Record<string, unknown>[], depth: number): unknown[] | undefined {
  const groups = new Map<string, { id: number; keys: string[]; rows: Record<string, unknown>[] }>();
  const order: number[] = [];
  for (const row of values) {
    const keys = Object.keys(row);
    const signature = JSON.stringify(keys);
    let group = groups.get(signature);
    if (!group) {
      group = { id: groups.size, keys, rows: [] };
      groups.set(signature, group);
    }
    group.rows.push(row);
    order.push(group.id);
  }
  if (groups.size === 1) {
    const keys = Object.keys(values[0]!);
    if (keys.length) return [3, keys, keys.map(key => inspectionColumns(values.map(row => row[key]), depth))];
  } else if (groups.size < values.length) {
    return [4, order, [...groups.values()].map(group => inspectionColumns(group.rows, depth))];
  }
  return undefined;
}

export function inspectionColumnValues(value: unknown, depth = 0): unknown[] {
  if (depth > 512 || !Array.isArray(value)) throw invalid();
  const [kind, data, children] = value;
  if (!Array.isArray(data)) throw invalid();
  if (kind === 0) return data;
  if (kind === 1) return zipRows(expandColumns(data, depth));
  if (kind === 3) return recordRows(data, children, depth);
  if (kind === 2) return listRows(data, inspectionColumnValues(children, depth + 1));
  if (kind !== 4 || !Array.isArray(children)) throw invalid();
  return groupRows(data, children.map(child => inspectionColumnValues(child, depth + 1)));
}

const invalid = () => new Error('Invalid inspection columns');

/** Columns of one length each, at least one. */
function expandColumns(columns: readonly unknown[], depth: number): unknown[][] {
  const expanded = columns.map(child => inspectionColumnValues(child, depth + 1));
  const first = expanded[0];
  if (!first || !expanded.every(column => column.length === first.length)) throw invalid();
  return expanded;
}

function zipRows(columns: readonly unknown[][]): unknown[] {
  return columns[0]!.map((_, index) => columns.map(column => column[index]));
}

function recordRows(keys: readonly unknown[], children: unknown, depth: number): unknown[] {
  if (!Array.isArray(children) || children.length !== keys.length || !keys.every(isKey) || new Set(keys).size !== keys.length) throw invalid();
  const columns = expandColumns(children, depth);
  // Define even "__proto__" as an own data field. Every row then has the same keys in the same order.
  const shape = Object.fromEntries(keys.map(key => [key, undefined]));
  return columns[0]!.map((_, index) => {
    const row = { ...shape } as Record<string, unknown>;
    for (let field = 0; field < keys.length; field++) row[keys[field]!] = columns[field]![index];
    return row;
  });
}

function isKey(key: unknown): key is string {
  return typeof key === 'string';
}

function listRows(lengths: readonly unknown[], flat: readonly unknown[]): unknown[] {
  let at = 0;
  const rows = lengths.map(value => {
    const length = value as number;
    if (!Number.isSafeInteger(length) || length < 0 || length > flat.length - at) throw invalid();
    const start = at;
    at += length;
    return flat.slice(start, at);
  });
  if (at !== flat.length) throw invalid();
  return rows;
}

function groupRows(ids: readonly unknown[], groups: readonly unknown[][]): unknown[] {
  const cursors = groups.map(() => 0);
  const rows = ids.map(value => {
    const id = value as number;
    if (!Number.isSafeInteger(id) || id < 0 || id >= groups.length || cursors[id]! >= groups[id]!.length) throw invalid();
    const at = cursors[id]!;
    cursors[id] = at + 1;
    return groups[id]![at];
  });
  if (!cursors.every((at, id) => at === groups[id]!.length)) throw invalid();
  return rows;
}
