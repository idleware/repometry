import { posix } from 'node:path';
import { fileTypesById } from '@repometry/report/internal/projections.js';
import { utf8 } from '@repometry/core/internal/model/snapshot.js';
import type { LineHunk, LineRange } from '@repometry/core/internal/model/changes.js';

const babelExtensions = new Set<string>(['javascript', 'typescript'].flatMap(id => fileTypesById.get(id)?.extensions ?? []));

export function changedSource(path: string, bytes: Uint8Array, gaps: Map<string, string>): string | undefined {
  let source: string;
  try {
    source = utf8(bytes);
  } catch {
    gaps.set(path, 'Changed source is not valid UTF-8');
    return undefined;
  }
  if (!hasGitLineCoordinates(path, source)) {
    gaps.set(path, 'Git and LCOV line coordinates may differ for this file');
    return undefined;
  }
  return source;
}

/** The JS/TS provider uses Git's LF offsets even when Babel recognizes Unicode separators. */
export function hasGitLineCoordinates(path: string, text: string): boolean {
  if (/\0|\r(?!\n)/.test(text)) return false;
  if (!/[\u2028\u2029]/.test(text)) return true;
  return babelExtensions.has(posix.extname(path));
}

export function patchHunks(patch: string): readonly LineHunk[] {
  return patch.split('\n').flatMap(line => {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: |$)/.exec(line);
    return match ? [{ base: { first: Number(match[1]), count: Number(match[2] ?? 1) },
      head: { first: Number(match[3]), count: Number(match[4] ?? 1) } }] : [];
  });
}

/** The changed lines of one side of the hunks, which Git reports in order and without overlap. */
export function lineRanges(sides: readonly { readonly first: number; readonly count: number }[]): readonly LineRange[] {
  const ranges: LineRange[] = [];
  for (const { first, count } of sides) {
    if (count === 0) continue;
    const last = first + count - 1;
    if (first < 1 || !Number.isSafeInteger(last) || first <= (ranges.at(-1)?.last ?? 0)) throw new Error('Invalid Git diff hunk range');
    ranges.push({ first, last });
  }
  return ranges;
}
