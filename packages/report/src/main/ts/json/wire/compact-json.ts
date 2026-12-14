export const compactJsonSchema = 'urn:repometry:schema:compact-json:1';

type Node = null | boolean | number | readonly Node[];

export interface CompactJson {
  readonly schema: typeof compactJsonSchema;
  readonly strings: readonly string[];
  readonly shapes: readonly (readonly string[])[];
  readonly data: Node;
}

export function packJson(value: unknown): CompactJson {
  const strings: string[] = [];
  const shapes: string[][] = [];
  const stringIds = new Map<string, number>();
  const shapeIds = new Map<string, number>();
  function pack(item: unknown, depth: number): Node {
    if (depth > 512) throw new Error('Compact JSON exceeds the nesting limit');
    if (item === null || item === undefined) return null;
    if (typeof item === 'boolean') return item;
    if (typeof item === 'number') return Number.isFinite(item) ? item : null;
    if (typeof item === 'string') return [0, intern(stringIds, strings, item, item)];
    if (Array.isArray(item)) return [1, ...item.map(value => pack(value, depth + 1))];
    if (typeof item !== 'object') throw new Error('Unsupported value in compact JSON');
    return packObject(item, depth);
  }
  /** An object is its shape's position, then its defined values in the shape's order. */
  function packObject(item: object, depth: number): Node {
    const entries = Object.entries(item);
    const keys: string[] = [];
    for (const [key, value] of entries) if (value !== undefined) keys.push(key);
    const node: Node[] = [intern(shapeIds, shapes, JSON.stringify(keys), keys) + 2];
    for (const [, value] of entries) if (value !== undefined) node.push(pack(value, depth + 1));
    return node;
  }
  const data = pack(value, 0);
  return { schema: compactJsonSchema, strings, shapes, data };
}

/** The position of a value in its list, added at the end when its key is new. */
function intern<T>(ids: Map<string, number>, list: T[], key: string, value: T): number {
  let index = ids.get(key);
  if (index === undefined) {
    index = list.length;
    list.push(value);
    ids.set(key, index);
  }
  return index;
}

export function unpackJson(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || !('schema' in value) || value.schema !== compactJsonSchema) return value;
  const candidate = value as Partial<CompactJson>;
  if (!Array.isArray(candidate.strings) || !candidate.strings.every(item => typeof item === 'string')
    || !Array.isArray(candidate.shapes) || !candidate.shapes.every(shape => Array.isArray(shape)
      && shape.every(key => typeof key === 'string') && new Set(shape).size === shape.length)) {
    throw new Error('Invalid compact JSON dictionary');
  }
  const { strings, shapes } = candidate as CompactJson;
  function unpack(item: unknown, depth: number): unknown {
    if (depth > 512) throw new Error('Compact JSON exceeds the nesting limit');
    if (item === null || typeof item === 'boolean' || typeof item === 'number') return item;
    if (!Array.isArray(item) || !Number.isSafeInteger(item[0])) throw new Error('Invalid compact JSON node');
    const [tag, ...values] = item as [number, ...unknown[]];
    if (tag === 0) {
      const id = values[0];
      if (values.length !== 1 || typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || id >= strings.length) {
        throw new Error('Invalid compact JSON string reference');
      }
      return strings[id];
    }
    if (tag === 1) return values.map(child => unpack(child, depth + 1));
    const keys = tag >= 2 ? shapes[tag - 2] : undefined;
    if (!keys || keys.length !== values.length) throw new Error('Invalid compact JSON object reference');
    return Object.fromEntries(keys.map((key, index) => [key, unpack(values[index], depth + 1)]));
  }
  return unpack(candidate.data, 0);
}
