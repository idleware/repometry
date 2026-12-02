import { digest } from '@repometry/core/internal/model/snapshot.js';
import { compactJsonSchema, packJson, unpackJson } from '../../json/wire/compact-json.js';
import type { CompactJson } from '../../json/wire/compact-json.js';
import { inspectionStringsSchema, sharedInspectionJson, sharedInspectionJsonSchema } from '../../json/wire/inspection-strings.js';
import type { WriteViewerAsset } from './inspection-assets.js';

export interface InspectionAssetStorage {
  write: WriteViewerAsset;
  read(path: string): Buffer | Promise<Buffer>;
  remove(path: string): void | Promise<void>;
}

const detailReference = /^details\/(?:[a-f0-9]{40}|[a-f0-9]{64})-[a-f0-9]{64}\.json$/;
const encodedWidth = (value: string | number): number => Buffer.byteLength(JSON.stringify(value));

export function inspectionStringFrequency() {
  const frequency = new Map<string, number>();
  const add = (strings: readonly string[]) => {
    for (const word of strings) if (!detailReference.test(word)) frequency.set(word, (frequency.get(word) ?? 0) + 1);
  };
  return { frequency, add };
}

export async function shareInspectionStrings(refs: Map<string, string>, detailBytes: number,
  storage: InspectionAssetStorage, frequency: ReadonlyMap<string, number>): Promise<Map<string, string>> {
  if (refs.size < 2) return refs;
  const { strings, ids, savings } = selectStrings(frequency);
  if (!strings.length) return refs;
  const bytes = Buffer.from(JSON.stringify({ schema: inspectionStringsSchema, strings }) + '\n');
  const route = 'details/strings-' + digest(bytes) + '.json';
  const overhead = Buffer.byteLength(JSON.stringify({ schema: sharedInspectionJsonSchema, sharedStrings: route }))
    - Buffer.byteLength(JSON.stringify({ schema: compactJsonSchema }));
  if ((savings - bytes.length - refs.size * overhead) * 10 < detailBytes) return refs;
  await storage.write(route, bytes);
  return rewriteDetails(refs, storage, route, ids);
}

function selectStrings(frequency: ReadonlyMap<string, number>) {
  const ranked = [...frequency].filter(([, count]) => count > 1)
    .map(([word, count]) => ({ word, count, valueBytes: encodedWidth(word) }));
  ranked.sort((a, b) => (b.count - 1) * b.valueBytes - (a.count - 1) * a.valueBytes);
  const strings: string[] = [];
  const ids = new Map<string, number>();
  let savings = 0;
  for (const { word, count, valueBytes } of ranked) {
    const gain = count * (valueBytes - encodedWidth(strings.length));
    if (gain <= valueBytes + 1) continue;
    ids.set(word, strings.length);
    strings.push(word);
    savings += gain;
  }
  return { strings, ids, savings };
}

async function rewriteDetails(refs: Map<string, string>, storage: InspectionAssetStorage, route: string,
  ids: ReadonlyMap<string, number>): Promise<Map<string, string>> {
  const rewritten = new Map<string, string>();
  const references = new Map<string, string>();
  for (const [sha, previous] of refs) {
    const compact = await readCompact(storage, previous);
    const file = unpackJson(compact) as { readonly chain?: readonly string[] };
    const packed = file.chain === undefined ? compact : packJson({ ...file, chain: file.chain.map(path => {
      const replacement = rewritten.get(path);
      if (replacement === undefined) throw new Error('Inspection change refers to an unwritten detail');
      return replacement;
    }) });
    const data = Buffer.from(JSON.stringify(sharedInspectionJson(packed, route, ids)) + '\n');
    const next = 'details/' + sha + '-' + digest(data) + '.json';
    await storage.write(next, data);
    await storage.remove(previous);
    rewritten.set(previous, next);
    references.set(sha, next);
  }
  return references;
}

async function readCompact(storage: InspectionAssetStorage, path: string): Promise<CompactJson> {
  return JSON.parse((await storage.read(path)).toString('utf8')) as CompactJson;
}
