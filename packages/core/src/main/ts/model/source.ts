import type { ForeignCodeInventory } from './foreign-code.js';

export type Subject =
  | { readonly kind: 'commit'; readonly id: string }
  | { readonly kind: 'working-tree'; readonly id: string };

export interface SourceFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** A 1-based inclusive range in source text. */
export type SourceLineRange = readonly [first: number, last: number];

export function isMergedLineRanges(value: unknown): value is readonly SourceLineRange[] {
  if (!Array.isArray(value)) return false;
  let previous = -1;
  for (const range of value as unknown[]) {
    if (!Array.isArray(range) || range.length !== 2) return false;
    const [first, last] = range as unknown[];
    if (typeof first !== 'number' || typeof last !== 'number' || !Number.isSafeInteger(first)
      || !Number.isSafeInteger(last) || first <= previous + 1 || last < first) return false;
    previous = last;
  }
  return true;
}

export const maxClaimedFileBytes = 1024 * 1024;
export const maxSourceBytes = 32 * 1024 * 1024;

/** How much of a file's start is searched for the NUL byte that marks it as binary. */
export const binaryProbeBytes = 8192;

export function isClaimedText(bytes: Uint8Array, sizeLimit = maxClaimedFileBytes): boolean {
  return bytes.byteLength <= sizeLimit && !bytes.subarray(0, binaryProbeBytes).includes(0);
}

export interface InventoryFile {
  readonly path: string;
  readonly lines: number | null;
  /** Size in bytes, from Git or the file system; independent of formatting, unlike lines. */
  readonly bytes?: number;
}

export interface SupplementalFileSelection {
  readonly matches: (path: string) => boolean;
  readonly accepts: (file: SourceFile) => boolean;
  readonly references?: (files: readonly SourceFile[]) => ReadonlySet<string>;
  /** Keep the name of a configuration input even when its bytes are unavailable. */
  readonly recordUnavailable?: (path: string) => boolean;
}

export interface SourceSnapshot {
  readonly subject: Subject;
  readonly files: readonly SourceFile[];
  readonly supplementalFiles?: readonly SourceFile[];
  readonly unavailableSupplementalFiles?: readonly string[];
  readonly projectManifests?: readonly SourceFile[];
  readonly foreignCode?: ForeignCodeInventory;
  /** Object IDs from the immutable Git tree, keyed by repository-relative path. */
  readonly blobIds?: ReadonlyMap<string, string>;
  readonly inventory?: readonly InventoryFile[];
  readonly generatedExcluded?: readonly string[];
  readonly oversizedClaims?: readonly string[];
  readonly oversizedSources?: readonly string[];
}
