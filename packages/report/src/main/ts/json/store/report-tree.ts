import { savedLanguageSyntax } from '@repometry/core/internal/model/saved-language-syntax.js';
import { types } from 'node:util';
import type { MeasurementRun } from './saved-measurements.js';
import { dependencyAdvisoryRecords } from '@repometry/core/internal/model/dependency-advisory.js';
import { dependencyRegistryRecords } from '@repometry/core/internal/model/dependency-registry.js';
import { savedCoverageEvidence, savedLicenseEvidence, savedScannerEvidence } from '@repometry/core/internal/model/saved-imports.js';
import { licenseDependencyInventory } from '@repometry/core/internal/model/license-evidence.js';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { comparePaths, digest } from '@repometry/core/internal/model/snapshot.js';

/**
 * A saved report keeps per-file rows in content-addressed objects, so an unchanged file version is stored once
 * however many commits share it. Shared repository-level products also get their own objects. The commit file keeps
 * the rest of the report and the row order.
 */
export const legacyStoredReportSchema = 'urn:repometry:schema:report-store:1';
export const treeStoreSchema = 'urn:repometry:schema:report-store:2';
export const storedReportSchema = 'urn:repometry:schema:report-store:3';

/** Hash the stored report and its references. The directory objects cover every path and descendant object ID. */
export function storedReportRevision(body: string, schema = storedReportSchema): string {
  return digest(`${schema}\n${body}`);
}

type Row = Readonly<Record<string, unknown>>;
type FileNode = Record<string, Row[][]>;
type Directory = Map<string, Directory | FileNode>;

/** Reads parsed objects in the order of `ids`. Versioned reports request content verification. */
export interface ObjectSource {
  read(ids: readonly string[], verify?: boolean): Promise<readonly unknown[]>;
  rowsWithPath?(rows: readonly Row[], path: string): readonly Row[];
}

/** Applied configuration that describes one commit rather than the profile, kept in the commit file. */
const commitConfig = ['churnWindow'];
const idPattern = /^[a-f0-9]{32}-[a-f0-9]{8}$/;

function objectId(value: string | Uint8Array): string {
  return digest(value).slice(0, 32);
}

/**
 * An object's name: the ID of its content, then a hint from the path it describes. Objects stay plain JSON, so Git
 * compresses them and stores a new version as a small difference from the last. Git finds the last version by the
 * end of the file name and by its folder, so every version of one path's object ends alike and shares a folder.
 */
function objectName(text: string, path: string): string {
  return `${objectId(text)}-${digest(path).slice(0, 8)}`;
}

export function objectPath(id: string): string {
  if (!idPattern.test(id)) throw new Error(`Invalid report object ID: ${id}`);
  return `objects/${objectBucket(id)}/${id}.json`;
}

export function objectBucket(id: string): string {
  return id.slice(33, 35);
}

export class ObjectError extends Error {
  constructor(readonly id: string, readonly reason: 'missing' | 'corrupt') {
    super(`Report object ${id} is ${reason}. Run repometry store check --repair, or analyze the commit again.`);
  }
}

/** An object ID ends with a path hint. Compare only the content hash. */
export function matchesObjectId(id: string, value: string | Uint8Array): boolean {
  return objectId(value) === id.slice(0, 32);
}

/** Reads an object and checks its content against its ID. */
export function objectText(id: string, bytes: Uint8Array | undefined): string {
  return present(id, bytes, true);
}

function present(id: string, bytes: Uint8Array | undefined, verify = false): string {
  if (bytes === undefined) throw new ObjectError(id, 'missing');
  if (verify && !matchesObjectId(id, bytes)) throw new ObjectError(id, 'corrupt');
  return (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)).toString('utf8');
}

function parsed(id: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ObjectError(id, 'corrupt');
  }
}

interface CachedObject {
  readonly text: string;
  readonly value: unknown;
  readonly verified: boolean;
}

/** Object texts read recently, up to `limit` characters; the oldest go first. Objects never change, so any reader may share it. */
export class ObjectCache {
  private readonly entries = new Map<string, CachedObject>();
  private size = 0;

  constructor(private readonly limit = 64 * 1024 * 1024, readonly shareParsed = false) {}

  clear(): void {
    this.entries.clear();
    this.size = 0;
  }

  get(id: string) {
    return this.entries.get(id);
  }

  set(id: string, entry: CachedObject): void {
    const previous = this.entries.get(id);
    if (previous !== undefined) {
      if (previous.verified || !entry.verified) return;
      this.size -= previous.text.length;
    }
    this.entries.set(id, entry);
    this.size += entry.text.length;
    for (const [oldest, entry] of this.entries) {
      if (this.size <= this.limit) break;
      this.entries.delete(oldest);
      this.size -= entry.text.length;
    }
  }
}

/**
 * An object source over stored bytes. Version 1 hashes the rebuilt report. Version 2 verifies the referenced objects.
 * Values are shared only in a read-only export session.
 */
export function storedObjects(load: (ids: readonly string[]) => Promise<readonly (Uint8Array | undefined)[]>,
  cache = new ObjectCache(0)): ObjectSource {
  const projected = cache.shareParsed ? new WeakMap<readonly Row[], { readonly path: string; readonly rows: readonly Row[] }>() : undefined;
  return {
    ...(projected === undefined ? {} : { rowsWithPath(rows, path) {
      const existing = projected.get(rows);
      if (existing?.path === path) return existing.rows;
      const expanded = rows.map(row => ({ ...row, path }));
      projected.set(rows, { path, rows: expanded });
      return expanded;
    } }),
    async read(ids, verify = false) {
      const entries = new Map<string, CachedObject | undefined>();
      const wanted: string[] = [];
      for (const id of ids) {
        if (entries.has(id)) continue;
        const cached = cache.get(id);
        const entry = verify && !cached?.verified ? undefined : cached;
        entries.set(id, entry);
        if (entry === undefined) wanted.push(id);
      }
      if (wanted.length) {
        const bytes = await load(wanted);
        for (const [position, id] of wanted.entries()) {
          const text = verify ? objectText(id, bytes[position]) : present(id, bytes[position]);
          entries.set(id, { text, value: cache.shareParsed ? parsed(id, text) : undefined, verified: verify });
        }
      }
      const values = ids.map(id => {
        const entry = entries.get(id)!;
        // Ordinary readers may edit the parsed values, so each occurrence needs its own copy.
        return cache.shareParsed ? entry.value : parsed(id, entry.text);
      });
      // Only texts that parsed are kept, so a damaged object can be read afresh once repaired.
      for (const id of wanted) {
        cache.set(id, entries.get(id)!);
      }
      return values;
    },
  };
}

// Repeated repository products use content-addressed objects shared across commits.
const sharedProducts = new Set([licenseDependencyInventory, dependencyAdvisoryRecords.id, dependencyRegistryRecords.id,
  savedCoverageEvidence, savedLicenseEvidence, savedScannerEvidence, savedLanguageSyntax].map(id => `products/${id}`));

const measurementOnly = [null] as const;

interface PackedFile {
  readonly measurements: readonly string[];
  /** A null marks the position of the measurements among the other encoded fields. */
  readonly fields: readonly (string | null)[];
}

interface StoredObject {
  readonly id: string;
  readonly text: string;
  readonly file?: PackedFile;
}

export type ObjectsByPath = ReadonlyMap<string, StoredObject>;

function sameFields<T>(previous: readonly T[], current: readonly T[]): boolean {
  return previous.length === current.length && previous.every((field, index) => field === current[index]);
}

/** Splits a report into the commit record and the objects it references. */
export function splitReport(report: Row, measurementRuns?: readonly MeasurementRun[], previous?: ObjectsByPath,
  verifyObjects = true) {
  const objects = new Map<string, string>();
  const verificationObjects = new Map<string, string>();
  const savedMeasurements = new Map<FileNode, string[]>();
  const byPath = previous === undefined ? undefined : new Map<string, StoredObject>();
  function keep(path: string, value: StoredObject): string {
    byPath?.set(path, value);
    objects.set(value.id, value.text);
    return value.id;
  }
  function putText(text: string, path: string, file?: PackedFile): string {
    const known = previous?.get(path);
    if (known?.text === text) return keep(path, file === undefined || known.file !== undefined ? known : { ...known, file });
    // The part after the content hash is the immutable hint for this path.
    const id = known === undefined ? objectName(text, path) : objectId(text) + known.id.slice(32);
    return keep(path, { id, text, file });
  }
  const put = (value: unknown, path: string) => putText(JSON.stringify(value), path);
  const lists: [string, readonly Row[]][] = [];
  const products: Record<string, string> = {};
  const catalog: Record<string, unknown> = {};
  mapParts(report, {
    list(slot, rows) {
      if (!Array.isArray(rows)) return;
      if (rows.length > 0 && sharedProducts.has(slot)) {
        products[slot] = put(rows, slot);
      } else {
        lists.push([slot, rows]);
      }
    },
    config: () => undefined, definitions: () => undefined, catalog: (key, value) => catalog[key] = value,
  });
  const namedPaths = new Set<string>();
  for (const [slot, rows] of lists) {
    const paths = slot === 'measurements' && measurementRuns !== undefined ? measurementRuns : rows;
    for (const { path } of paths) if (typeof path === 'string') namedPaths.add(path);
  }
  const paths = [...namedPaths].sort(comparePaths);
  const index = new Map(paths.map((path, position) => [path, position]));
  const nodes = paths.map((): FileNode => ({}));
  const entries = new Map(lists.map(([slot, rows]) => [slot, slot === 'measurements' && measurementRuns !== undefined
    ? liftMeasurements(rows, measurementRuns, index, nodes, savedMeasurements) : liftRows(rows, slot, index, nodes)]));
  const config = isRecord(report.appliedConfig) ? report.appliedConfig : {};
  const profile = put({
    appliedConfig: mapEntries(config, (key, value) => commitConfig.includes(key) ? null : value),
    definitions: report.definitions,
    ...(isRecord(report.pluginData) ? { catalog } : {}),
  }, '');
  const stored = mapParts(report, {
    list: (slot, rows) => Object.hasOwn(products, slot) ? null : entries.get(slot) ?? rows,
    config: () => Object.fromEntries(Object.entries(config).filter(([key]) => commitConfig.includes(key))),
    definitions: () => null, catalog: () => null,
  });
  const tree = writeDirectory(directoryOf(paths, nodes), put, (node, rows, path) => {
    const measurements = savedMeasurements.get(node);
    if (measurements === undefined) return put(rows, path);
    const names = Object.keys(rows);
    const fields = names.length === 1 ? measurementOnly
      : names.map(name => name === 'measurements' ? null : JSON.stringify(name) + ':' + JSON.stringify(rows[name]));
    const known = previous?.get(path);
    const file = known?.file;
    let id: string;
    if (file !== undefined && sameFields(file.measurements, measurements) && sameFields(file.fields, fields)) {
      id = keep(path, known!);
    } else {
      const measurementJson = '"measurements":[' + measurements.join(',') + ']';
      const text = '{' + (fields === measurementOnly ? measurementJson : fields.map(field => field ?? measurementJson).join(',')) + '}';
      id = putText(text, path, byPath === undefined ? undefined : { measurements, fields });
    }
    if (verifyObjects) {
      if (fields === measurementOnly) verificationObjects.set(id, '{}');
      else {
        const { measurements: _placeholder, ...other } = rows;
        verificationObjects.set(id, JSON.stringify(other));
      }
    }
    return id;
  }, '/');
  return { stored: { profile, tree, ...(Object.keys(products).length ? { products } : {}), report: stored }, objects, verificationObjects, byPath };
}

/** Plain JSON parts can be split and joined by construction. Unusual JSON behavior uses the full round-trip check. */
export function hasStableReportParts(report: Row): boolean {
  const { measurements: _rows, ...metadata } = report;
  if (!stableJson(metadata, 0)) return false;
  const config = metadata.appliedConfig;
  if (isRecord(config) && commitConfig.some(key => Object.hasOwn(config, key) && config[key] === undefined)) return false;
  let stable = true;
  mapParts(metadata, {
    list(_slot, rows) {
      if (!Array.isArray(rows)) return rows;
      for (const row of rows) {
        if (!isRecord(row) || typeof row.path === 'string' && !Object.prototype.propertyIsEnumerable.call(row, 'path')) stable = false;
      }
      return rows;
    },
    config: value => value, definitions: value => value, catalog: (_key, value) => value,
  });
  return stable;
}

function stableJson(value: unknown, depth: number): boolean {
  if (value === null || typeof value !== 'object') return typeof value !== 'function' && typeof value !== 'bigint' && typeof value !== 'symbol';
  if (depth >= 128 || types.isProxy(value) || Object.hasOwn(value, 'toJSON')) return false;
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype || Object.hasOwn(value, Symbol.iterator)
      || Object.hasOwn(Array.prototype, 'toJSON')) return false;
    for (let index = 0; index < value.length; index++) {
      const field = Object.getOwnPropertyDescriptor(value, index);
      if (field === undefined || !Object.hasOwn(field, 'value') || !stableJson(field.value, depth + 1)) return false;
    }
    return true;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype || Object.hasOwn(Object.prototype, 'toJSON')) return false;
  for (const name of Object.keys(value)) {
    const field = Object.getOwnPropertyDescriptor(value, name)!;
    if (!Object.hasOwn(field, 'value') || !stableJson(field.value, depth + 1)) return false;
  }
  return true;
}

/** Rebuilds the exact report a commit record was split from. */
export async function rebuildReport(stored: unknown, source: ObjectSource, verify = false,
  measurementGroups?: (readonly Row[])[]): Promise<Readonly<Record<string, unknown>>> {
  if (!isRecord(stored) || typeof stored.profile !== 'string' || typeof stored.tree !== 'string' || !isRecord(stored.report)) {
    throw new Error('Invalid stored report');
  }
  if (stored.products !== undefined && !isRecord(stored.products)) throw new Error('Invalid stored report products');
  const products = Object.entries(stored.products ?? {});
  const ids = products.map(([slot, id]) => {
    if (!slot.startsWith('products/') || typeof id !== 'string') throw new Error('Invalid stored report product');
    return id;
  });
  const [[profile, ...rows], files] = await Promise.all([source.read([stored.profile, ...ids], verify), readTree(stored.tree, source, verify)]);
  const shared = new Map(products.map(([slot], index) => [slot, rows[index]]));
  const config = isRecord(profile) ? profile.appliedConfig : undefined;
  if (!isRecord(profile) || !isRecord(config)) throw new Error('Invalid stored report profile');
  const catalog = isRecord(profile.catalog) ? profile.catalog : {};
  const expand = rowExpander(files, source.rowsWithPath, measurementGroups);
  return mapParts(stored.report, {
    list: (slot, entries) => shared.has(slot) ? shared.get(slot) : expand(slot, entries),
    config: value => ({ ...config, ...(isRecord(value) ? value : {}) }),
    definitions: () => profile.definitions,
    catalog: (key, value) => Object.hasOwn(catalog, key) ? catalog[key] : value,
  });
}

interface Parts {
  /** A list whose rows may name a file, under the slot its rows take in file objects. */
  list(slot: string, rows: unknown): unknown;
  config(value: unknown): unknown;
  definitions(value: unknown): unknown;
  /** A plugin catalog entry: everything in plugin data besides products and inventory. */
  catalog(key: string, value: unknown): unknown;
}

/** The one place that knows which parts of a report are per file, per profile or per commit. */
function mapParts(report: Readonly<Record<string, unknown>>, parts: Parts): Record<string, unknown> {
  return mapEntries(report, (key, value) => {
    if (key === 'appliedConfig') return parts.config(value);
    if (key === 'definitions') return parts.definitions(value);
    if (key === 'measurements' || key === 'diagnostics' || key === 'findings' || key === 'ruleSkips') return parts.list(key, value);
    if (key !== 'pluginData' || !isRecord(value)) return value;
    return mapEntries(value, (name, item) => name === 'products'
      ? isRecord(item) ? mapEntries(item, (contract, rows) => parts.list(`products/${contract}`, rows)) : item
      : name === 'inventory' ? parts.list(name, item) : parts.catalog(name, item));
  });
}

/** Moves file rows into their file nodes. Each run of one file's rows becomes a [file, count] range entry. */
function liftRows(rows: readonly Row[], slot: string, index: ReadonlyMap<string, number>, nodes: FileNode[]): unknown[] {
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
      const previous = entries.at(-1);
      if (Array.isArray(previous) && previous[0] + previous[1] === file) previous[1]++;
      else entries.push([file, 1]);
      last = file;
    }
    // Keep the key order of the row; the path comes back from the tree.
    runs.at(-1)!.push({ ...row, path: 0 });
  }
  return entries;
}

function liftMeasurements(rows: readonly Row[], runs: readonly MeasurementRun[], index: ReadonlyMap<string, number>,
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
    const previous = entries.at(-1);
    if (Array.isArray(previous) && previous[0] + previous[1] === file) previous[1]++;
    else entries.push([file, 1]);
  }
  return entries;
}

function rowExpander(files: ReadonlyMap<string, FileNode>, shared: ObjectSource['rowsWithPath'],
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
      const [first, count] = entry as unknown[];
      if (typeof first !== 'number' || typeof count !== 'number' || !Number.isSafeInteger(first) || !Number.isSafeInteger(count)
        || first < 0 || count < 1 || first + count > ordered.length) throw new Error('Invalid stored report rows');
      for (let file = first; file < first + count; file++) {
        const [path, node] = ordered[file]!;
        const position = cursors.get(file) ?? 0;
        cursors.set(file, position + 1);
        const rows = node[slot]?.[position];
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
    }
    if (inline.length) groups?.push(inline);
    return expanded;
  };
}

function directoryOf(paths: readonly string[], nodes: readonly FileNode[]): Directory {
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
function writeDirectory(directory: Directory, put: (value: unknown, path: string) => string,
  file: (node: FileNode, rows: FileNode, path: string) => string, path: string): string {
  return put([...directory].sort(([a], [b]) => comparePaths(a, b)).map(([name, value]) => {
    if (value instanceof Map) return [name, writeDirectory(value, put, file, path + name)];
    const { inventory, ...rows } = value;
    return [name, { ...(inventory ? { inventory } : {}), ...(Object.keys(rows).length ? { data: file(value, rows, path + name) } : {}) }];
  }), path);
}

async function readTree(root: string, source: ObjectSource, verify: boolean): Promise<Map<string, FileNode>> {
  const files = new Map<string, FileNode>();
  const data: [string, string][] = [];
  let level: [string, string][] = [['', root]];
  while (level.length) {
    const directories = await source.read(level.map(([, id]) => id), verify);
    const next: [string, string][] = [];
    level.forEach(([prefix], position) => {
      const entries = directories[position];
      if (!Array.isArray(entries)) throw new Error('Invalid stored report tree');
      for (const entry of entries) {
        const [name, value] = Array.isArray(entry) ? entry as unknown[] : [];
        if (typeof name !== 'string') throw new Error('Invalid stored report tree');
        const path = prefix + name;
        if (name.endsWith('/') && typeof value === 'string') next.push([path, value]);
        else if (!name.endsWith('/') && isRecord(value)) {
          files.set(path, Array.isArray(value.inventory) ? { inventory: value.inventory as Row[][] } : {});
          if (typeof value.data === 'string') data.push([path, value.data]);
        } else throw new Error('Invalid stored report tree');
      }
    });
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

function mapEntries(value: Readonly<Record<string, unknown>>, map: (key: string, item: unknown) => unknown): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, map(key, item)]));
}
