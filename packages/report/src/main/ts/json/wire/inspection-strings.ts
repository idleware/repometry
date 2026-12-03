import { compactJsonSchema, unpackJson } from './compact-json.js';
import type { CompactJson } from './compact-json.js';

export const inspectionStringsSchema = 'urn:repometry:schema:viewer-inspection-strings:1';
export const sharedInspectionJsonSchema = 'urn:repometry:schema:inspection-shared-json:1';
export const inspectionStringsRoute = /^details\/strings-[a-f0-9]{64}\.json$/;

type SharedInspectionJson = Omit<CompactJson, 'schema' | 'strings'> & {
  readonly schema: typeof sharedInspectionJsonSchema;
  readonly sharedStrings: string;
  readonly strings: readonly (string | number)[];
};

export function sharedInspectionJson(value: CompactJson, route: string, ids: ReadonlyMap<string, number>): SharedInspectionJson {
  return { ...value, schema: sharedInspectionJsonSchema, sharedStrings: route,
    strings: value.strings.map(word => ids.get(word) ?? word) };
}

export function readInspectionStrings(text: string): readonly string[] {
  const value = JSON.parse(text) as { schema?: unknown; strings?: unknown } | null;
  if (value?.schema !== inspectionStringsSchema || !Array.isArray(value.strings)
    || !value.strings.every(word => typeof word === 'string') || new Set(value.strings).size !== value.strings.length) {
    throw new Error('Invalid shared inspection strings');
  }
  return value.strings;
}

export async function unpackInspectionJson(value: unknown,
  load: (path: string) => Promise<readonly string[]>): Promise<unknown> {
  const shared = value as Partial<SharedInspectionJson> | null;
  if (shared?.schema !== sharedInspectionJsonSchema) return unpackJson(value);
  if (typeof shared.sharedStrings !== 'string' || !inspectionStringsRoute.test(shared.sharedStrings)
    || !Array.isArray(shared.strings)) throw new Error('Invalid shared inspection JSON');
  const dictionary = await load(shared.sharedStrings);
  const strings = shared.strings.map(entry => {
    if (typeof entry === 'string') return entry;
    if (!Number.isSafeInteger(entry) || entry < 0 || entry >= dictionary.length) {
      throw new Error('Invalid shared inspection string reference');
    }
    return dictionary[entry]!;
  });
  return unpackJson({ ...shared, schema: compactJsonSchema, strings });
}
