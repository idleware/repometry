import { comparePaths } from '@repometry/core/internal/model/snapshot.js';
import type { GoSource } from './go-cover-source.js';

export { goCoverSource, type CoverageSource } from './go-cover-source.js';

interface Block {
  readonly first: number;
  readonly last: number;
  readonly statements: number;
  hits: number;
}

export function goCoverToLcov(text: string, input: string, source: GoSource): string {
  const [header, ...records] = text.split(/\r?\n/);
  const mode = /^mode: (set|count|atomic)$/.exec(header ?? '')?.[1];
  if (!mode) throw new Error(`Invalid Go coverprofile ${input} at line 1: expected mode: set, count, or atomic`);
  const files = new Map<string, Map<string, Block>>();
  const reader = { mode, files, paths: new Map<string, string>(), source };
  for (const [index, record] of records.entries()) {
    if (record === '' && index === records.length - 1) break;
    readBlock(reader, input, record, index + 2);
  }

  return renderLcov(files, source.lines);
}

function readBlock({ mode, files, paths, source }: {
  mode: string; files: Map<string, Map<string, Block>>; paths: Map<string, string>; source: GoSource;
}, input: string, record: string, line: number): void {
  const match = /^([^\0]+):(\d+)\.(\d+),(\d+)\.(\d+) (\d+) (\d+)$/.exec(record);
  if (!match) throw invalidBlock(input, line, 'expected file:startLine.startColumn,endLine.endColumn statements hits');
  const coordinates = match.slice(2).map(Number) as BlockCoordinates;
  if (!validCoordinates(coordinates)) throw invalidBlock(input, line, 'invalid block coordinates or counts');
  const [first, startColumn, end, endColumn, statements, count] = coordinates;
  const raw = match[1]!;
  const path = paths.get(raw) ?? source.path(raw);
  paths.set(raw, path);
  const blocks = files.get(path) ?? new Map<string, Block>();
  files.set(path, blocks);
  const key = `${first}.${startColumn},${end}.${endColumn}`;
  const previous = blocks.get(key);
  if (previous && previous.statements !== statements) throw invalidBlock(input, line, 'conflicting statement counts for the same block');
  const hits = mode === 'set' ? Number((previous?.hits ?? 0) > 0 || count > 0) : (previous?.hits ?? 0) + count;
  if (!Number.isSafeInteger(hits)) throw invalidBlock(input, line, 'hit count exceeds the supported integer range');
  // Go's end column is exclusive. A block ending at column 1 never touches that source line.
  const last = end - Number(endColumn === 1);
  blocks.set(key, { first, last: end === first && endColumn === startColumn ? first - 1 : last, statements, hits });
}

function invalidBlock(input: string, line: number, reason: string): Error {
  return new Error(`Invalid Go coverprofile ${input} at line ${line}: ${reason}`);
}

type BlockCoordinates = [number, number, number, number, number, number];

function validCoordinates(coordinates: BlockCoordinates): boolean {
  const [first, startColumn, end, endColumn] = coordinates;
  if (!coordinates.every(Number.isSafeInteger)) return false;
  if (first < 1 || startColumn < 1 || endColumn < 1 || end < first) return false;
  return end !== first || endColumn >= startColumn;
}

function renderLcov(files: ReadonlyMap<string, ReadonlyMap<string, Block>>, sourceLines: GoSource['lines']): string {
  const output: string[] = [];
  for (const [path, blocks] of [...files].sort(([left], [right]) => comparePaths(left, right))) {
    output.push(`SF:${path}`);
    const lines = lineHits(blocks, sourceLines.get(path));
    for (const [line, hits] of [...lines].sort(([left], [right]) => left - right)) output.push(`DA:${line},${hits}`);
    output.push('end_of_record');
  }
  return output.join('\n');
}

function lineHits(blocks: ReadonlyMap<string, Block>, length: number | undefined): Map<number, number> {
  const lines = new Map<number, number>();
  if (length === undefined) return lines;
  for (const { first, last, statements, hits } of blocks.values()) {
    if (statements === 0 || first > last) continue;
    // Include a single out-of-range line to let LCOV flag stale coverage without expanding arbitrary coordinates.
    for (let line = Math.min(first, length + 1); line <= Math.min(last, length + 1); line++) {
      // Separate blocks on one line can observe the same execution.
      lines.set(line, Math.max(lines.get(line) ?? 0, hits));
    }
  }
  return lines;
}
