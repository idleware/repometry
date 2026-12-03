import { digest } from '@repometry/core/internal/model/snapshot.js';
import { recordChanges } from '@repometry/report/internal/json/wire/inspection-changes.js';
import { packedInspectionFile, maxInspectionLinks } from '@repometry/report/internal/json/wire/inspection-delta.js';
import { packJson } from '@repometry/report/internal/json/wire/compact-json.js';
import { inspectionPartSpan, inspectionRowsSchema, splitInspectionRows } from '@repometry/report/internal/json/wire/inspection-parts.js';
import { InspectionPaths } from '@repometry/report/internal/json/wire/inspection-path-index.js';
import { inspectionRecords } from '@repometry/report/internal/json/wire/inspection-records.js';
import type { InspectionRecords } from '@repometry/report/internal/json/wire/inspection-records.js';
import type { InspectionAsset } from '@repometry/report/internal/json/wire/inspection-details-model.js';

import { shareSections } from '../../../main/ts/report/html/site/inspection-assets.js';
import type { InspectionDraft, WriteViewerAsset } from '../../../main/ts/report/html/site/inspection-assets.js';

// The v5 writer is a fixture generator for the compatible readers. Production exports v6.
export function writeInspectionFiles(text: string, newestFirst: Iterable<InspectionAsset> | AsyncIterable<InspectionAsset>,
  write: WriteViewerAsset): Promise<Map<string, string>> {
  const paths = new InspectionPaths(text);
  const shared = new Set<string>();
  async function* drafts(): AsyncIterable<InspectionDraft> {
    for await (const asset of newestFirst) {
      yield { sha: asset.sha, records: await shareSections(inspectionRecords(asset, paths), shared, write) };
    }
  }
  return writeInspectionDrafts(text, drafts(), write);
}

/** Every eighth inspection after a keyframe is an anchor. */
const anchorSpacing = 8;

/** The newest commit the next changes are written against, and what a reader fetches to rebuild it. */
type Anchor = {
  readonly records: InspectionRecords;
  /** The keyframe, then each anchor up to and including this one. */
  readonly chain: readonly string[];
  /** The bytes of the anchors' changes on that chain, without the keyframe. */
  readonly bytes: number;
};

/**
 * The newest inspection is a keyframe. Every eighth one after it is an anchor: a change against the previous anchor or
 * the keyframe. The inspections between are changes against the nearest newer anchor, one link past the anchor chain.
 * A new keyframe starts when an anchor's followers would exceed the link limit, or when the changes a reader fetches
 * for one inspection would outgrow the keyframe with its parts. A keyframe keeps its path records in parts cut at fixed
 * positions, so keyframes share every part whose records did not change and the export writes it once.
 */
async function writeInspectionDrafts(text: string, newestFirst: AsyncIterable<InspectionDraft>,
  write: WriteViewerAsset): Promise<Map<string, string>> {
  const references = new Map<string, string>();
  const index = `details/paths-${digest(text)}.txt`;
  const written = new Set<string>();
  // An anchor's records are compared with up to eight later ones.
  const serialized = new WeakMap<object, string>();
  const stringify = (value: unknown): string | undefined => {
    if (typeof value !== 'object' || value === null) return JSON.stringify(value);
    let json = serialized.get(value);
    if (json === undefined) {
      json = JSON.stringify(value);
      serialized.set(value, json);
    }
    return json;
  };
  let positions: number | undefined;
  let span: number | undefined;
  let previous: InspectionRecords | undefined;
  let anchor: Anchor | undefined;
  let offset = 0;
  let frameBytes = 0;
  for await (const { sha, records } of newestFirst) {
    if (previous === undefined) await write(index, Buffer.from(text));
    let bytes: Buffer | undefined;
    const anchored = (offset + 1) % anchorSpacing === 0;
    if (anchor !== undefined && (!anchored || anchor.chain.length < maxInspectionLinks)) {
      const { set, drop } = recordChanges(anchor.records, records, stringify);
      const packed = packedInspectionFile(sha, index, set, { chain: [...anchor.chain], drop });
      const change = Buffer.from(JSON.stringify(packed) + '\n');
      if (anchor.bytes + change.length <= frameBytes) {
        bytes = change;
      }
    }
    const path = (data: Buffer) => `details/${sha}-${digest(data)}.json`;
    if (bytes !== undefined) {
      offset++;
      if (anchored) {
        anchor = { records, chain: [...anchor!.chain, path(bytes)], bytes: anchor!.bytes + bytes.length };
      }
    } else {
      positions ??= new InspectionPaths(text).size;
      span ??= inspectionPartSpan(positions, records);
      const { rest, parts } = splitInspectionRows(records, span);
      const routes: string[] = [];
      frameBytes = 0;
      for (const rows of parts) {
        const packedRows = packJson({ schema: inspectionRowsSchema, rows });
        const part = Buffer.from(JSON.stringify(packedRows) + '\n');
        const route = `details/rows-${digest(part)}.json`;
        if (!written.has(route)) {
          await write(route, part);
          written.add(route);
        }
        routes.push(route);
        frameBytes += part.length;
      }
      const packed = packedInspectionFile(sha, index, rest, undefined, routes.length ? routes : undefined);
      bytes = Buffer.from(JSON.stringify(packed) + '\n');
      frameBytes += bytes.length;
      offset = 0;
      anchor = { records, chain: [path(bytes)], bytes: 0 };
    }
    await write(path(bytes), bytes);
    references.set(sha, path(bytes));
    previous = records;
  }
  return references;
}
