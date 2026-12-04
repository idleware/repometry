import { posix } from 'node:path';
import { gitText, gitUtf8 } from './git.js';
import { javascriptType, typescriptType } from '@repometry/core/internal/model/file-types.js';
import { physicalLines, utf8 } from '@repometry/core/internal/model/snapshot.js';
import type { SourceSnapshot } from '@repometry/core/internal/model/snapshot.js';

import type { GitChanges, LineHunk, LineRange } from '@repometry/core/internal/model/changes.js';
export type { GitChanges, LineRange } from '@repometry/core/internal/model/changes.js';

const babelExtensions = new Set<string>([...javascriptType.extensions, ...typescriptType.extensions]);

export const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
export const regularFile = /^100(?:644|755)$/;
export const diffMethod = { algorithm: 'myers', indentHeuristic: false, renameThresholdPercent: 50, renameLimit: 1000 } as const;
export const stableDiff = ['--no-color', '--no-ext-diff', '--no-textconv', `--diff-algorithm=${diffMethod.algorithm}`, '--no-indent-heuristic'] as const;

export async function findMergeBase(repository: string, base: string, head: string): Promise<string> {
  if (!oid.test(base) || !oid.test(head)) throw new Error('Merge base requires full commit IDs');
  let found: string;
  try {
    found = await gitText(repository, ['merge-base', '--all', base, head]);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 1) {
      throw new Error('No merge base found. Make the histories of both commits available locally, with a full Git checkout.');
    }
    throw error;
  }
  const candidates = found.trim().split(/\s+/);
  const first = candidates[0];
  if (candidates.length !== 1 || !first || !oid.test(first)) throw new Error('The selected commits need one unambiguous merge base');
  return first;
}

export async function readChanges(repository: string, base: string, head: SourceSnapshot,
  excludes: (path: string) => boolean, isSource: (path: string) => boolean): Promise<GitChanges> {
  if (!oid.test(base) || head.subject.kind !== 'commit' || !oid.test(head.subject.id)) throw new Error('Git diff requires full commit IDs');
  const files = new Map<string, readonly LineRange[]>();
  const gaps = new Map<string, string>();
  if (base === head.subject.id) return { files, gaps };

  const contents = new Map(head.files.map(file => [file.path, file.bytes]));
  const raw = await gitUtf8(repository, ['diff', ...stableDiff, '--raw', '-z', '--no-abbrev',
    `--find-renames=${diffMethod.renameThresholdPercent}%`, `-l${diffMethod.renameLimit}`, base, head.subject.id, '--']);
  for (const change of rawChanges(raw)) {
    const bytes = contents.get(change.path);
    if (!bytes || !regularFile.test(change.mode)) continue;
    const before = change.previous && isSource(change.previous.path) && !excludes(change.previous.path)
      ? change.previous.oid : undefined;
    if (before === change.oid) continue;
    let source: string;
    try {
      source = utf8(bytes);
    } catch {
      gaps.set(change.path, 'Changed source is not valid UTF-8');
      continue;
    }
    if (!hasGitLineCoordinates(change.path, source)) {
      gaps.set(change.path, 'Git and LCOV line coordinates may differ for this file');
      continue;
    }
    const length = physicalLines(source);
    const ranges = before
      ? lineRanges((await diffBlobHunks(repository, before, change.oid)).map(hunk => hunk.head))
      : (length === 0 ? [] : [{ first: 1, last: length }]);
    if (ranges.some(range => range.last > length)) throw new Error('Git reported changes beyond the source lines');
    if (ranges.length > 0) files.set(change.path, ranges);
  }
  return { files, gaps };
}

/** The JS/TS provider uses Git's LF offsets even when Babel recognizes Unicode separators. */
export function hasGitLineCoordinates(path: string, text: string): boolean {
  if (/\0|\r(?!\n)/.test(text)) return false;
  if (!/[\u2028\u2029]/.test(text)) return true;
  return babelExtensions.has(posix.extname(path));
}

interface RawChange {
  readonly path: string;
  readonly mode: string;
  readonly oid: string;
  readonly previous?: { readonly path: string; readonly oid: string };
}

export function rawChanges(text: string): readonly RawChange[] {
  if (text === '') return [];
  const fields = text.split('\0');
  if (fields.pop() !== '') throw new Error('Invalid Git raw diff terminator');
  const changes: RawChange[] = [];
  for (let i = 0; i < fields.length;) {
    const header = /^:(\d{6}) (\d{6}) ([a-f0-9]+) ([a-f0-9]+) ([ACDMRT])\d*$/.exec(fields[i++] ?? '');
    const oldPath = fields[i++];
    const status = header?.[5];
    const path = status === 'C' || status === 'R' ? fields[i++] : oldPath;
    const oldId = header?.[3];
    const newId = header?.[4];
    const mode = header?.[2];
    if (!oldPath || !path || !mode || !oldId || !newId || !oid.test(oldId) || !oid.test(newId)) {
      throw new Error('Invalid Git raw diff entry');
    }
    const previous = status !== 'A' && status !== 'C' && regularFile.test(header![1]!)
      ? { path: oldPath, oid: oldId } : undefined;
    changes.push({ path, mode, oid: newId, previous });
  }
  return changes;
}

export function addedRanges(patch: string): readonly LineRange[] {
  return lineRanges(patchHunks(patch).map(hunk => hunk.head));
}

export function removedRanges(patch: string): readonly LineRange[] {
  return lineRanges(patchHunks(patch).map(hunk => hunk.base));
}

export async function diffBlobHunks(repository: string, before: string, after: string): Promise<readonly LineHunk[]> {
  if (before === after) return [];
  return patchHunks(await gitText(repository, ['diff', ...stableDiff, '--text', '--unified=0', '--inter-hunk-context=0', before, after, '--']));
}

function patchHunks(patch: string): readonly LineHunk[] {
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
