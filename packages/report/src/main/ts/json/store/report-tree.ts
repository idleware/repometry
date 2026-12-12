import { savedLanguageSyntax } from '@repometry/core/internal/model/saved-language-syntax.js';
import type { MeasurementRun } from './saved-measurements.js';
import { dependencyAdvisoryRecords } from '@repometry/core/internal/model/dependency-advisory.js';
import { dependencyRegistryRecords } from '@repometry/core/internal/model/dependency-registry.js';
import { savedCoverageEvidence, savedLicenseEvidence, savedScannerEvidence } from '@repometry/core/internal/model/saved-imports.js';
import { licenseDependencyInventory } from '@repometry/core/internal/model/license-evidence.js';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { comparePaths, digest } from '@repometry/core/internal/model/snapshot.js';
import { directoryOf, readTree, rowExpander, writeDirectory } from './report-directory.js';
import type { FileNode } from './report-directory.js';
import { objectId, objectName } from './report-objects.js';
import type { ObjectSource, Row } from './report-objects.js';

export { ObjectCache, ObjectError, matchesObjectId, objectBucket, objectPath, objectText, storedObjects } from './report-objects.js';
export type { ObjectSource } from './report-objects.js';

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

/** Applied configuration that describes one commit rather than the profile, kept in the commit file. */
export const commitConfig = ['churnWindow'];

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
export function mapParts(report: Readonly<Record<string, unknown>>, parts: Parts): Record<string, unknown> {
  return mapEntries(report, (key, value) => {
    switch (key) {
      case 'appliedConfig': return parts.config(value);
      case 'definitions': return parts.definitions(value);
      case 'measurements':
      case 'diagnostics':
      case 'findings':
      case 'ruleSkips': return parts.list(key, value);
      case 'pluginData': return isRecord(value) ? mapEntries(value, (name, item) => mapPluginPart(name, item, parts)) : value;
      default: return value;
    }
  });
}

function mapPluginPart(name: string, item: unknown, parts: Parts): unknown {
  if (name === 'products') return isRecord(item) ? mapEntries(item, (contract, rows) => parts.list(`products/${contract}`, rows)) : item;
  return name === 'inventory' ? parts.list(name, item) : parts.catalog(name, item);
}

function appendFileRange(entries: unknown[], file: number): void {
  const previous = entries.at(-1);
  if (Array.isArray(previous) && previous[0] + previous[1] === file) previous[1]++;
  else entries.push([file, 1]);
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
      appendFileRange(entries, file);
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
    appendFileRange(entries, file);
  }
  return entries;
}

function mapEntries(value: Readonly<Record<string, unknown>>, map: (key: string, item: unknown) => unknown): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, map(key, item)]));
}
