import { gzipSync } from 'node:zlib';
import { digest } from '@repometry/core/internal/model/snapshot.js';
import { recordChanges } from '../../json/wire/inspection-changes.js';
import { inspectionColumns } from '../../json/wire/inspection-columns.js';
import { compactPagesSchema, inspectionPagesSchema } from '../../json/wire/inspection-pages.js';
import { InspectionPaths, inspectionPathIndex } from '../../json/wire/inspection-path-index.js';
import {
  inspectionRecords, isInspectionPathKey, type InspectionRecords,
} from '../../json/wire/inspection-records.js';
import { type InspectionAsset } from '../../json/wire/inspection-details-model.js';
import { shareSections } from './inspection-assets.js';
import type { InspectionDraft, WriteViewerAsset } from './inspection-assets.js';

type Page = { base: string; events: string[]; length: number; id?: string };
type Cursor = readonly [Page, number];

function pageContent(base: string, events: string[]): Buffer {
  const rows: InspectionRecords = JSON.parse(base);
  const columns = JSON.stringify(inspectionColumns(Object.values(rows)));
  // The values several events change share one column; each event keeps its keys and deletions.
  if (events.length > 1) {
    const changed: unknown[] = [];
    const descriptors = events.map(event => {
      const [set, drop] = JSON.parse(event) as [InspectionRecords, string[]];
      for (const value of Object.values(set)) changed.push(value);
      return [Object.keys(set), drop];
    });
    return Buffer.from('[' + JSON.stringify(Object.keys(rows)) + ',' + columns + ','
      + JSON.stringify(descriptors) + ',' + JSON.stringify(inspectionColumns(changed)) + ']');
  }
  return Buffer.from('[' + JSON.stringify(Object.keys(rows)) + ',' + columns + ',[' + events.join(',') + ']]');
}

function groupChanges(changes: { set: InspectionRecords; drop: readonly string[] }, group: (key: string) => number) {
  const groups = new Map<number, { set: Record<string, unknown>; drop: string[] }>();
  function changed(key: string) {
    const n = group(key);
    if (!groups.has(n)) groups.set(n, { set: Object.create(null), drop: [] });
    return groups.get(n)!;
  }
  for (const [key, value] of Object.entries(changes.set)) changed(key).set[key] = value;
  for (const key of changes.drop) changed(key).drop.push(key);
  return groups;
}

function resetPages(pages: Map<number, Page>, reset: Map<number, Record<string, unknown>>, records: InspectionRecords,
  group: (key: string) => number): void {
  for (const [key, value] of Object.entries(records)) {
    const base = reset.get(group(key));
    if (base) base[key] = value;
  }
  for (const [n, base] of reset) pages.set(n, { base: JSON.stringify(base), events: [], length: 0 });
}

/** A live request already selects one revision. Its page and path index travel in that response. */
export function liveInspectionPage(asset: InspectionAsset): Buffer {
  const index = inspectionPathIndex([asset]);
  const records = inspectionRecords(asset, new InspectionPaths(index));
  const inline = gzipSync(pageContent(JSON.stringify(records), []), { level: 6 }).toString('base64');
  return Buffer.from(JSON.stringify({ schema: inspectionPagesSchema, sha: asset.sha, index, inline }));
}

/** Keep one open page per group. A cursor can reference an open page before its content hash is known.
 * Flushing releases the payload; history retains only the page identity and the event count at each revision.
 */
export async function writePages(text: string, inspections: AsyncIterable<InspectionAsset> | undefined,
  prepared: AsyncIterable<InspectionDraft> | undefined, write: WriteViewerAsset,
  retainPage?: (name: string, content: Buffer) => boolean | Promise<boolean>) {
  const paths = new InspectionPaths(text);
  const index = 'details/paths-' + digest(text) + '.gz';
  const span = Math.max(1024, Math.ceil(paths.size / 16));
  const group = (key: string) => isInspectionPathKey(key) && Number(key) >= 0 ? 1 + Math.floor(Number(key) / span) : 0;
  const shared = new Set<string>();
  async function* drafts() {
    for await (const asset of inspections!) {
      yield { sha: asset.sha, records: await shareSections(inspectionRecords(asset, paths), shared, write) };
    }
  }
  const pages = new Map<number, Page>();
  const revisions = new Map<string, Cursor[]>();
  async function flush(page: Page) {
    const content = pageContent(page.base, page.events);
    const id = digest(content);
    const name = 'details/page-' + id + '.gz';
    if (!await retainPage?.(name, content)) await write(name, gzipSync(content, { level: 6 }));
    page.id = id;
    page.base = '';
    page.events = [];
  }
  let previous: Pick<InspectionDraft, 'sha' | 'records'> | undefined;
  for await (const draft of (prepared ?? drafts()) as AsyncIterable<InspectionDraft>) {
    const { sha, records } = draft;
    if (!previous) {
      const content = Buffer.from(text);
      if (!await retainPage?.(index, content)) await write(index, gzipSync(content));
    }
    const changes = !previous ? { set: records, drop: [] } : draft.changes?.base === previous.sha
      ? draft.changes : recordChanges(previous.records, records);
    await updatePages(changes, records);
    revisions.set(sha, [...pages.values()].map(page => [page, page.events.length]));
    previous = { sha, records };
  }
  for (const page of pages.values()) await flush(page);
  return writeRevisionRefs(revisions, index, write);

  async function updatePages(changes: Parameters<typeof groupChanges>[0], records: InspectionRecords): Promise<void> {
    const reset = new Map<number, Record<string, unknown>>();
    for (const [n, change] of groupChanges(changes, group)) {
      const page = pages.get(n);
      const event = page && JSON.stringify([change.set, change.drop]);
      if (page && event && page.length + event.length <= page.base.length && page.events.length < 256) {
        page.events.push(event);
        page.length += event.length;
      } else {
        if (page) await flush(page);
        reset.set(n, Object.create(null));
      }
    }
    if (reset.size) resetPages(pages, reset, records, group);
  }
}

async function writeRevisionRefs(revisions: ReadonlyMap<string, Cursor[]>, index: string, write: WriteViewerAsset) {
  const refs = new Map<string, string>();
  for (const [sha, cursors] of revisions) {
    const pages = cursors.map(([page, end]) => [page.id, end]);
    const bytes = Buffer.from(JSON.stringify({ schema: compactPagesSchema, sha, index, pages }) + '\n');
    const route = 'details/' + sha + '-' + digest(bytes) + '.json';
    await write(route, bytes);
    refs.set(sha, route);
  }
  return refs;
}
