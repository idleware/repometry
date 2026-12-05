import { isInspectionRecord } from './inspection-records.js';

/** Values from one column. Group records by shape and store each field together across all rows of that shape. */
export function inspectionColumns(values: unknown[], depth = 0): unknown[] {
  if (values.length < 2 || depth >= 256) return [0, values];
  const pack = (column: unknown[]) => inspectionColumns(column, depth + 1);
  if (values.every(Array.isArray)) {
    const width = values[0]!.length;
    if (width > 0 && width <= 16 && values.every(value => value.length === width)) {
      return [1, Array.from({ length: width }, (_, index) => pack(values.map(value => value[index])))];
    }
    return [2, values.map(value => value.length), pack(values.flat())];
  }
  if (values.every(isInspectionRecord)) {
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
      if (keys.length) return [3, keys, keys.map(key => pack(values.map(row => row[key])))];
    } else if (groups.size < values.length) {
      return [4, order, [...groups.values()].map(group => pack(group.rows))];
    }
  }
  return [0, values];
}

export function inspectionColumnValues(value: unknown, depth = 0): unknown[] {
  const invalid = () => new Error('Invalid inspection columns');
  if (depth > 512 || !Array.isArray(value)) throw invalid();
  const [kind, data, children] = value;
  if (!Array.isArray(data)) throw invalid();
  const expand = (child: unknown) => inspectionColumnValues(child, depth + 1);
  if (kind === 0) return data;
  if (kind === 1 || kind === 3) {
    if (kind === 3 && (!Array.isArray(children) || children.length !== data.length
      || !data.every(key => typeof key === 'string') || new Set(data).size !== data.length)) throw invalid();
    const columns: unknown[][] = (kind === 1 ? data : children).map(expand);
    const first = columns[0];
    if (!first || !columns.every(column => column.length === first.length)) throw invalid();
    if (kind === 1) return first.map((_, index) => columns.map(column => column[index]));
    // Define even "__proto__" as an own data field. Every row then has the same keys in the same order.
    const shape = Object.fromEntries(data.map(key => [key, undefined]));
    return first.map((_, index) => {
      const row = { ...shape } as Record<string, unknown>;
      for (let field = 0; field < data.length; field++) row[data[field]] = columns[field]![index];
      return row;
    });
  }
  if (kind === 2) {
    const flat = expand(children);
    let at = 0;
    const rows = data.map(length => {
      if (!Number.isSafeInteger(length) || length < 0 || length > flat.length - at) throw invalid();
      const start = at;
      at += length;
      return flat.slice(start, at);
    });
    if (at !== flat.length) throw invalid();
    return rows;
  }
  if (kind !== 4 || !Array.isArray(children)) throw invalid();
  const groups = children.map(expand);
  const cursors = groups.map(() => 0);
  const rows = data.map(id => {
    if (!Number.isSafeInteger(id) || id < 0 || id >= groups.length || cursors[id]! >= groups[id]!.length) throw invalid();
    const at = cursors[id]!;
    cursors[id] = at + 1;
    return groups[id]![at];
  });
  if (!cursors.every((at, id) => at === groups[id]!.length)) throw invalid();
  return rows;
}
