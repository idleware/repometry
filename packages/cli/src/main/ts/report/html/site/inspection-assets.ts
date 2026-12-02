import { digest } from '@repometry/core/internal/model/snapshot.js';
import { recordChanges } from '../../json/wire/inspection-changes.js';
import { packedInspectionFile, maxInspectionLinks } from '../../json/wire/inspection-delta.js';
import { packJson } from '../../json/wire/compact-json.js';
import { inspectionSectionsSchema, sharedInspectionSections, withSharedInspectionSections } from '../../json/wire/inspection-sections.js';
import { InspectionPaths } from '../../json/wire/inspection-path-index.js';
import { inspectionRecords } from '../../json/wire/inspection-records.js';
import type { InspectionRecords } from '../../json/wire/inspection-records.js';
import type { InspectionAsset } from '../../json/wire/inspection-details-model.js';

export type WriteViewerAsset = (name: string, bytes: Buffer) => void | Promise<void>;

export interface InspectionDraft {
  readonly sha: string;
  readonly records: InspectionRecords;
  readonly changes?: ReturnType<typeof recordChanges>;
}

export function writeInspectionFiles(text: string, newestFirst: Iterable<InspectionAsset> | AsyncIterable<InspectionAsset>,
  write: WriteViewerAsset, readStrings?: (words: readonly string[]) => void): Promise<Map<string, string>> {
  const paths = new InspectionPaths(text);
  const shared = new Set<string>();
  async function* drafts(): AsyncIterable<InspectionDraft> {
    for await (const asset of newestFirst) {
      yield { sha: asset.sha, records: await shareSections(inspectionRecords(asset, paths), shared, write) };
    }
  }
  return writeInspectionDrafts(text, drafts(), write, readStrings);
}

export async function writeInspectionDrafts(text: string, newestFirst: AsyncIterable<InspectionDraft>,
  write: WriteViewerAsset, readStrings?: (words: readonly string[]) => void): Promise<Map<string, string>> {
  const references = new Map<string, string>();
  const index = `details/paths-${digest(text)}.txt`;
  let previous: InspectionRecords | undefined;
  let chain: string[] = [];
  let frameBytes = 0;
  let changeBytes = 0;
  for await (const { sha, records, changes } of newestFirst) {
    if (previous === undefined) await write(index, Buffer.from(text));
    let bytes: Buffer | undefined;
    let strings: readonly string[];
    if (previous !== undefined && chain.length <= maxInspectionLinks) {
      const { set, drop } = changes ?? recordChanges(previous, records);
      const packed = packedInspectionFile(sha, index, set, { chain, drop });
      const change = Buffer.from(JSON.stringify(packed) + '\n');
      if (changeBytes + change.length <= frameBytes) {
        bytes = change;
        strings = packed.strings;
        changeBytes += change.length;
      }
    }
    if (bytes === undefined) {
      const packed = packedInspectionFile(sha, index, records);
      bytes = Buffer.from(JSON.stringify(packed) + '\n');
      strings = packed.strings;
      frameBytes = bytes.length;
      changeBytes = 0;
      chain = [];
    }
    const path = `details/${sha}-${digest(bytes)}.json`;
    await write(path, bytes);
    readStrings?.(strings!);
    references.set(sha, path);
    previous = records;
    chain.push(path);
  }
  return references;
}

export async function shareSections(records: InspectionRecords, written: Set<string>, write: WriteViewerAsset): Promise<InspectionRecords> {
  const sections = sharedInspectionSections(records);
  if (!Object.keys(sections).length) return records;
  const text = JSON.stringify(packJson({ schema: inspectionSectionsSchema, sections })) + '\n';
  const path = 'details/sections-' + digest(text) + '.json';
  if (!written.has(path)) {
    await write(path, Buffer.from(text));
    written.add(path);
  }
  return withSharedInspectionSections(records, path);
}
