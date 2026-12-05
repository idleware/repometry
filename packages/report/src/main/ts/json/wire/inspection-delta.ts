import { checkInspectionDigest, compactPagesSchema, gzipText, inspectionPagesSchema, packedIndexRoute, readPage } from './inspection-pages.js';
import { applyInspectionChanges } from './inspection-changes.js';
import { packJson } from './compact-json.js';
import { InspectionPaths, inspectionPathIndex, inspectionPathRoute } from './inspection-path-index.js';
import { inspectionRowsRoute, readInspectionRows } from './inspection-parts.js';
import { inspectionRecords, isInspectionPathKey, isInspectionRecord, restoreInspection } from './inspection-records.js';
import type { InspectionRecords, InspectionRecordVersion } from './inspection-records.js';
import type { InspectionAsset } from './inspection-details-model.js';
import { inspectionSectionsRoute, readInspectionSections } from './inspection-sections.js';
import { inspectionStringsRoute, readInspectionStrings, unpackInspectionJson } from './inspection-strings.js';

export const inspectionDeltaSchema = 'urn:repometry:schema:viewer-inspection:5';
const schemas: Readonly<Record<string, InspectionRecordVersion>> = {
  'urn:repometry:schema:viewer-inspection:2': 2,
  'urn:repometry:schema:viewer-inspection:3': 3,
  'urn:repometry:schema:viewer-inspection:4': 4,
  [inspectionDeltaSchema]: 5,
};
export const maxInspectionLinks = 16;
const inspectionRoute = /^(details|inspection)\/([a-f0-9]{40}|[a-f0-9]{64})-([a-f0-9]{64})\.json$/;

type InspectionFile = {
  readonly version: InspectionRecordVersion;
  readonly sha: string;
  readonly index: string;
  readonly set: InspectionRecords;
  readonly parts?: readonly string[];
  readonly chain?: readonly string[];
  readonly drop?: readonly string[];
};

type ChangeReference = { readonly chain: readonly string[]; readonly drop: readonly string[] };

/** A keyframe names the parts that hold its path records; a change names its chain instead. */
export function packedInspectionFile(sha: string, index: string, set: InspectionRecords, change?: ChangeReference,
  parts?: readonly string[]) {
  return packJson({ schema: inspectionDeltaSchema, sha, index, ...change, ...(parts === undefined ? {} : { parts }), set });
}

export function inspectionFile(sha: string, index: string, set: InspectionRecords, change?: ChangeReference): string {
  return JSON.stringify(packedInspectionFile(sha, index, set, change)) + '\n';
}

export function localInspectionFile(asset: InspectionAsset): string {
  const index = inspectionPathIndex([asset]);
  return inspectionFile(asset.sha, index, inspectionRecords(asset, new InspectionPaths(index)));
}

function parseFile(path: string, file: unknown): InspectionFile {
  const route = inspectionRoute.exec(path);
  if (!route || !isInspectionRecord(file) || file.sha !== route[2]
    || typeof file.sha !== 'string' || typeof file.index !== 'string' || !isInspectionRecord(file.set)) {
    throw new Error('Invalid inspection asset');
  }
  const { sha, index, set, chain, drop, parts } = file;
  const version = typeof file.schema === 'string' && Object.hasOwn(schemas, file.schema) ? schemas[file.schema] : undefined;
  if (version === undefined) throw new Error('Invalid inspection schema');
  if (route[1] === 'details' && !inspectionPathRoute.test(index)) throw new Error('Invalid inspection index reference');
  if (parts !== undefined) {
    if (version < 5 || route[1] !== 'details' || chain !== undefined || !Array.isArray(parts) || parts.length === 0
      || !parts.every(part => typeof part === 'string' && inspectionRowsRoute.test(part)) || new Set(parts).size !== parts.length
      || Object.keys(set).some(isInspectionPathKey)) {
      throw new Error('Invalid inspection parts');
    }
  }
  if (chain === undefined && drop === undefined) return { sha, index, set, version, ...(parts === undefined ? {} : { parts }) };
  if (route[1] !== 'details' || !Array.isArray(chain) || chain.length === 0 || chain.length > maxInspectionLinks
    || !chain.every(link => typeof link === 'string' && link.startsWith('details/') && inspectionRoute.test(link))
    || !Array.isArray(drop) || !drop.every(key => typeof key === 'string') || new Set(drop).size !== drop.length) {
    throw new Error('Invalid inspection change');
  }
  if (new Set([path, ...chain]).size !== chain.length + 1) throw new Error('Circular inspection changes');
  return { sha, index, set, version, chain, drop };
}

/** A cache per report session shares fetches and leaves failed reads retryable. */
function cached<T>(load: (path: string) => Promise<T>, limit = Infinity): (path: string) => Promise<T> {
  const pending = new Map<string, Promise<T>>();
  return path => {
    let result = pending.get(path);
    if (result === undefined) {
      result = load(path).catch((error: unknown) => {
        if (pending.get(path) === result) pending.delete(path);
        throw error;
      });
      pending.set(path, result);
      if (pending.size > limit) pending.delete(pending.keys().next().value!);
    }
    return result;
  };
}

export function inspectionDecoder(load: (path: string) => Promise<string | undefined>,
  loadPage?: (path: string) => Promise<Uint8Array | undefined>): (path: string) => Promise<InspectionAsset> {
  async function read(path: string): Promise<string> {
    const text = await load(path);
    if (text === undefined) throw new Error('Inspection asset is unavailable');
    return text;
  }
  const sharedStrings = cached(async path => {
    if (!inspectionStringsRoute.test(path)) throw new Error('Invalid inspection strings route');
    return readInspectionStrings(await read(path));
  });
  const pages = new Map<string, ReturnType<typeof readPage>>();
  async function page(id: string, checked: boolean) {
    const cacheKey = checked ? compactPagesSchema + id : id;
    const path = 'details/page-' + id + '.gz';
    let result = pages.get(cacheKey);
    if (!result) {
      result = (async () => {
        const bytes = await loadPage?.(path);
        if (!bytes) throw new Error('Inspection page is unavailable');
        return readPage(bytes, checked ? id : undefined);
      })();
      pages.set(cacheKey, result);
      if (pages.size > 34) pages.delete(pages.keys().next().value!);
      try { await result; } catch (error) {
        if (pages.get(cacheKey) === result) pages.delete(cacheKey);
        throw error;
      }
    }
    return result;
  }
  async function readHeader(path: string) {
    const route = inspectionRoute.exec(path);
    if (!route) throw new Error('Invalid inspection route');
    const text = await read(path);
    const header: unknown = JSON.parse(text);
    if (!isInspectionRecord(header) || (header.schema !== inspectionPagesSchema && header.schema !== compactPagesSchema)) {
      return { legacy: parseFile(path, await unpackInspectionJson(header, sharedStrings)) } as const;
    }
    if (header.schema === inspectionPagesSchema && route[1] === 'inspection' && route[2] === header.sha && typeof header.sha === 'string'
      && typeof header.index === 'string' && typeof header.inline === 'string') {
      const binary = atob(header.inline);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
      return { sha: header.sha, local: await readPage(bytes), paths: new InspectionPaths(header.index) } as const;
    }
    const checked = header.schema === compactPagesSchema;
    if (checked) checkInspectionDigest(new TextEncoder().encode(text), route[3]!);
    if (route[1] !== 'details' || route[2] !== header.sha || typeof header.sha !== 'string'
      || typeof header.index !== 'string' || !(checked ? packedIndexRoute : inspectionPathRoute).test(header.index)
      || !Array.isArray(header.pages) || header.pages.length > 17) throw new Error('Invalid inspection pages');
    const cursors = header.pages.map((cursor: unknown) => {
      if (!Array.isArray(cursor) || cursor.length !== 2 || typeof cursor[0] !== 'string'
        || !/^[a-f0-9]{64}$/.test(cursor[0]) || !Number.isInteger(cursor[1])) throw new Error('Invalid inspection cursor');
      return [cursor[0], Number(cursor[1])] as const;
    });
    return { sha: header.sha, index: header.index, checked, cursors } as const;
  }
  const localHeader = cached(readHeader, 1);
  const staticHeader = cached(readHeader, 128);
  const headers = (path: string) => path.startsWith('inspection/') ? localHeader(path) : staticHeader(path);
  async function files(path: string) {
    const file = (await headers(path)).legacy;
    if (!file) throw new Error('Invalid inspection change chain');
    return file;
  }
  const indexes = cached(async path => {
    const packed = packedIndexRoute.exec(path);
    if (packed) {
      const bytes = await loadPage?.(path);
      if (!bytes) throw new Error('Inspection path index is unavailable');
      return new InspectionPaths(await gzipText(bytes, packed[1]!));
    }
    if (!inspectionPathRoute.test(path)) throw new Error('Invalid inspection index route');
    return new InspectionPaths(await read(path));
  });
  const sharedSections = cached(async path => {
    if (!inspectionSectionsRoute.test(path)) throw new Error('Invalid inspection sections route');
    return readInspectionSections(await read(path));
  });
  const rows = cached(async path => {
    if (!inspectionRowsRoute.test(path)) throw new Error('Invalid inspection rows route');
    return readInspectionRows(await unpackInspectionJson(JSON.parse(await read(path)), sharedStrings));
  });
  /** A keyframe's parts load together as soon as the keyframe names them. */
  const frameRows = async (path: string) => Promise.all(((await files(path)).parts ?? []).map(rows));
  return async path => {
    const header = await headers(path);
    if (header.local) return restoreInspection(header.sha, header.local(0), header.paths, 5);
    if (header.cursors) {
      const [paths, groups] = await Promise.all([indexes(header.index),
        Promise.all(header.cursors.map(async ([id, end]) => (await page(id, header.checked))(end)))]);
      const records: Record<string, unknown> = Object.create(null);
      for (const group of groups) {
        for (const [key, value] of Object.entries(group)) {
          if (Object.hasOwn(records, key)) throw new Error('Duplicate inspection record');
          records[key] = value;
        }
      }
      if (typeof records.sections === 'string') Object.assign(records, await sharedSections(records.sections));
      return restoreInspection(header.sha, records, paths, 5);
    }
    const first = await files(path);
    const chain = first.chain ?? [];
    const deriveDirectories = first.version >= 3;
    const fieldChanges = first.version >= 4;
    const ownSections = deriveDirectories && chain.length === 0 && typeof first.set.sections === 'string'
      ? sharedSections(first.set.sections) : undefined;
    const [paths, ancestors, frameSections, parts] = await Promise.all([
      path.startsWith('inspection/') ? new InspectionPaths(first.index) : indexes(first.index),
      Promise.all(chain.map(files)),
      ownSections,
      frameRows(chain[0] ?? path),
    ]);
    for (const [position, ancestor] of ancestors.entries()) {
      if (ancestor.index !== first.index || ancestor.version !== first.version) throw new Error('Inspection index changed within a chain');
      const prefix = ancestor.chain ?? [];
      if (prefix.length !== position || prefix.some((link, index) => link !== chain[index])) {
        throw new Error('Inconsistent inspection change chain');
      }
    }
    const records: Record<string, unknown> = Object.create(null);
    for (const part of parts) {
      for (const [key, value] of Object.entries(part)) {
        if (Object.hasOwn(records, key)) throw new Error('Duplicate inspection path record');
        records[key] = value;
      }
    }
    for (const next of [...ancestors, first]) applyInspectionChanges(records, next.set, next.drop, fieldChanges && next.chain !== undefined);
    if (deriveDirectories && records.sections !== undefined) {
      if (typeof records.sections !== 'string') throw new Error('Invalid inspection sections reference');
      const shared = frameSections ?? await sharedSections(records.sections);
      for (const [key, value] of Object.entries(shared)) {
        if (Object.hasOwn(records, key)) throw new Error('Duplicate inspection section');
        records[key] = value;
      }
    }
    return restoreInspection(first.sha, records, paths, first.version);
  };
}
