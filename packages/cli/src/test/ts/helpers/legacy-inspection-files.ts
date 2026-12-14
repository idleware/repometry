import { digest } from '@repometry/core/internal/model/snapshot.js';
import { recordChanges } from '@repometry/report/internal/json/wire/inspection-changes.js';
import { inspectionDeltaSchema, maxInspectionLinks } from '@repometry/report/internal/json/wire/inspection-delta.js';
import { packJson } from '@repometry/report/internal/json/wire/compact-json.js';
import { inspectionRowsSchema } from '@repometry/report/internal/json/wire/inspection-parts.js';
import { InspectionPaths, inspectionPathIndex } from '@repometry/report/internal/json/wire/inspection-path-index.js';
import { inspectionRecords, isInspectionPathKey } from '@repometry/report/internal/json/wire/inspection-records.js';
import type { InspectionRecords } from '@repometry/report/internal/json/wire/inspection-records.js';
import type { InspectionAsset } from '@repometry/report/internal/json/wire/inspection-details-model.js';

import { shareSections } from '@repometry/report/internal/html/site/inspection-assets.js';
import type { InspectionDraft, WriteViewerAsset } from '@repometry/report/internal/html/site/inspection-assets.js';

// The v5 writer is a fixture generator for the compatible readers.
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
  const stringify = cachedStringify();
  let positions: number | undefined;
  let span: number | undefined;
  let first = true;
  let anchor: Anchor | undefined;
  let offset = 0;
  let frameBytes = 0;
  for await (const { sha, records } of newestFirst) {
    if (first) await write(index, Buffer.from(text));
    first = false;
    const anchored = (offset + 1) % anchorSpacing === 0;
    let bytes = anchor && (!anchored || anchor.chain.length < maxInspectionLinks)
      ? changeFile(anchor, { sha, records }, index, stringify, frameBytes) : undefined;
    const path = (data: Buffer) => `details/${sha}-${digest(data)}.json`;
    if (bytes !== undefined) {
      offset++;
      if (anchored) {
        anchor = { records, chain: [...anchor!.chain, path(bytes)], bytes: anchor!.bytes + bytes.length };
      }
    } else {
      positions ??= new InspectionPaths(text).size;
      span ??= inspectionPartSpan(positions, records);
      const frame = await keyframeFile({ sha, records }, index, span, write, written);
      ({ bytes, frameBytes } = frame);
      offset = 0;
      anchor = { records, chain: [path(bytes)], bytes: 0 };
    }
    await write(path(bytes), bytes);
    references.set(sha, path(bytes));
  }
  return references;
}

/** JSON of a value, remembered per object: an anchor's records are compared with up to eight later ones. */
function cachedStringify(): (value: unknown) => string | undefined {
  const serialized = new WeakMap<object, string>();
  return value => {
    if (typeof value !== 'object' || value === null) return JSON.stringify(value);
    let json = serialized.get(value);
    if (json === undefined) {
      json = JSON.stringify(value);
      serialized.set(value, json);
    }
    return json;
  };
}

/** The change of these records against the anchor, unless it would not be smaller than the keyframe it replaces. */
function changeFile(anchor: Anchor, { sha, records }: InspectionDraft, index: string,
  stringify: (value: unknown) => string | undefined, frameBytes: number): Buffer | undefined {
  const { set, drop } = recordChanges(anchor.records, records, stringify);
  const packed = packedInspectionFile(sha, index, set, { chain: [...anchor.chain], drop });
  const change = Buffer.from(JSON.stringify(packed) + '\n');
  return anchor.bytes + change.length <= frameBytes ? change : undefined;
}

/** Writes the parts of a keyframe that are new; returns the keyframe and what a reader fetches for it. */
async function keyframeFile({ sha, records }: InspectionDraft, index: string, span: number, write: WriteViewerAsset,
  written: Set<string>): Promise<{ bytes: Buffer; frameBytes: number }> {
  const { rest, parts } = splitInspectionRows(records, span);
  const routes: string[] = [];
  let frameBytes = 0;
  for (const rows of parts) {
    const part = Buffer.from(JSON.stringify(packJson({ schema: inspectionRowsSchema, rows })) + '\n');
    const route = `details/rows-${digest(part)}.json`;
    if (!written.has(route)) {
      await write(route, part);
      written.add(route);
    }
    routes.push(route);
    frameBytes += part.length;
  }
  const packed = packedInspectionFile(sha, index, rest, undefined, routes.length ? routes : undefined);
  const bytes = Buffer.from(JSON.stringify(packed) + '\n');
  return { bytes, frameBytes: frameBytes + bytes.length };
}

type ChangeReference = { readonly chain: readonly string[]; readonly drop: readonly string[] };

/** A keyframe names the parts that hold its path records; a change names its chain instead. */
function packedInspectionFile(sha: string, index: string, set: InspectionRecords, change?: ChangeReference,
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

const partsPerFrame = 48;
const minPartBytes = 32 * 1024;

/**
 * How many positions a part covers on average: a large frame splits into about 48 parts, a small one into fewer of at
 * least 32 KiB. An export decides it once, from its newest frame, so every frame cuts at the same positions.
 */
function inspectionPartSpan(positions: number, records: InspectionRecords): number {
  let bytes = 0;
  for (const [key, value] of Object.entries(records)) if (isInspectionPathKey(key)) bytes += JSON.stringify(value).length;
  const parts = Math.min(partsPerFrame, Math.max(1, Math.floor(bytes / minPartBytes)));
  return Math.max(1, Math.ceil((positions + 1) / parts));
}

/** FNV-1a over the decimal position: a part ends after a position whose hash the span divides, whatever its record holds. */
function endsPart(position: number, span: number): boolean {
  const text = String(position);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  return hash % span === 0;
}

/**
 * Splits a frame's path records into runs of positions with fixed cuts, so a part whose records did not change is the
 * same part in the next frame. The other records stay in the frame.
 */
function splitInspectionRows(records: InspectionRecords, span: number) {
  const rest: Record<string, unknown> = {};
  const positions: number[] = [];
  for (const [key, value] of Object.entries(records)) {
    if (isInspectionPathKey(key)) positions.push(Number(key));
    else rest[key] = value;
  }
  positions.sort((left, right) => left - right);
  const parts: Record<string, unknown>[] = [];
  let current: Record<string, unknown> = {};
  let empty = true;
  for (const position of positions) {
    current[position] = records[position];
    empty = false;
    if (endsPart(position, span)) {
      parts.push(current);
      current = {};
      empty = true;
    }
  }
  if (!empty) parts.push(current);
  return { rest, parts };
}
