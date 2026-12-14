import { checkInspectionDigest, compactPagesSchema, gzipText, inspectionPagesSchema, packedIndexRoute, readPage } from './inspection-pages.js';
import { applyInspectionChanges } from './inspection-changes.js';
import { InspectionPaths, inspectionPathRoute } from './inspection-path-index.js';
import { inspectionRowsRoute, readInspectionRows } from './inspection-parts.js';
import { isInspectionRecord, restoreInspection } from './inspection-records.js';
import { checkInspectionChain, inspectionRoute, isInlineHeader, parseInspectionFile, readPagesHeader } from './inspection-delta-header.js';
import type { PagesHeader } from './inspection-delta-header.js';
import type { InspectionAsset } from './inspection-details-model.js';
import { inspectionSectionsRoute, readInspectionSections } from './inspection-sections.js';
import { inspectionStringsRoute, readInspectionStrings, unpackInspectionJson } from './inspection-strings.js';

export { inspectionDeltaSchema, maxInspectionLinks } from './inspection-delta-header.js';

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
  /** A checked page's key carries the schema before its id, so one cache of 34 pages holds both kinds. */
  const pages = cached(async key => {
    const id = key.slice(-64);
    const bytes = await loadPage?.('details/page-' + id + '.gz');
    if (!bytes) throw new Error('Inspection page is unavailable');
    return readPage(bytes, key === id ? undefined : id);
  }, 34);
  const page = (id: string, checked: boolean) => pages(checked ? compactPagesSchema + id : id);
  async function readHeader(path: string) {
    const route = inspectionRoute.exec(path);
    if (!route) throw new Error('Invalid inspection route');
    const text = await read(path);
    const header: unknown = JSON.parse(text);
    if (!isInspectionRecord(header) || (header.schema !== inspectionPagesSchema && header.schema !== compactPagesSchema)) {
      return { legacy: parseInspectionFile(path, await unpackInspectionJson(header, sharedStrings)) } as const;
    }
    if (isInlineHeader(header, route)) {
      return { sha: header.sha, local: await readPage(base64Bytes(header.inline)), paths: new InspectionPaths(header.index) } as const;
    }
    const checked = header.schema === compactPagesSchema;
    if (checked) checkInspectionDigest(new TextEncoder().encode(text), route[3]!);
    return { ...readPagesHeader(header, route, checked ? packedIndexRoute : inspectionPathRoute), checked } as const;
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
  async function pagedInspection(header: PagesHeader & { readonly checked: boolean }) {
    const [paths, groups] = await Promise.all([indexes(header.index),
      Promise.all(header.cursors.map(async ([id, end]) => (await page(id, header.checked))(end)))]);
    const records: Record<string, unknown> = Object.create(null);
    for (const group of groups) assignNew(records, group, 'Duplicate inspection record');
    if (typeof records.sections === 'string') Object.assign(records, await sharedSections(records.sections));
    return restoreInspection(header.sha, records, paths, 5);
  }
  async function chainedInspection(path: string) {
    const first = await files(path);
    const chain = first.chain ?? [];
    const deriveDirectories = first.version >= 3;
    const ownSections = deriveDirectories && chain.length === 0 && typeof first.set.sections === 'string'
      ? sharedSections(first.set.sections) : undefined;
    const [paths, ancestors, frameSections, parts] = await Promise.all([
      path.startsWith('inspection/') ? new InspectionPaths(first.index) : indexes(first.index),
      Promise.all(chain.map(files)),
      ownSections,
      frameRows(chain[0] ?? path),
    ]);
    checkInspectionChain(first, ancestors);
    const records: Record<string, unknown> = Object.create(null);
    for (const part of parts) assignNew(records, part, 'Duplicate inspection path record');
    const fieldChanges = first.version >= 4;
    for (const next of [...ancestors, first]) applyInspectionChanges(records, next.set, next.drop, fieldChanges && next.chain !== undefined);
    if (deriveDirectories && records.sections !== undefined) {
      if (typeof records.sections !== 'string') throw new Error('Invalid inspection sections reference');
      assignNew(records, frameSections ?? await sharedSections(records.sections), 'Duplicate inspection section');
    }
    return restoreInspection(first.sha, records, paths, first.version);
  }
  return async path => {
    const header = await headers(path);
    if (header.local) return restoreInspection(header.sha, header.local(0), header.paths, 5);
    return header.legacy ? chainedInspection(path) : pagedInspection(header);
  };
}

function base64Bytes(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function assignNew(records: Record<string, unknown>, source: Record<string, unknown>, duplicate: string): void {
  for (const [key, value] of Object.entries(source)) {
    if (Object.hasOwn(records, key)) throw new Error(duplicate);
    records[key] = value;
  }
}
