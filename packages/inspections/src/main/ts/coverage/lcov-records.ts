import { posix, win32 } from 'node:path';
import type { CoverageInput } from '@repometry/core/internal/inspection-plugin.js';
import { addHits, fileRecords, lcovDetails } from './lcov-details.js';

export function mapCoverage({ text, root, sourceLines, codeLines, unclassified, excludes }: CoverageInput) {
  const files = new Map<string, Map<number, number>>();
  const details = lcovDetails(sourceLines);
  const gaps = new Map<string, string>();
  let active: string | undefined;
  let ignored = false;
  let sawSource = false;
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const record = index + 1;
    if (line.startsWith('SF:')) {
      beginSource(line, record);
    } else if (line.startsWith('DA:')) {
      readLine(active, line, record);
    } else if (/^(?:BRDA|FN|FNDA):/.test(line)) {
      readDetails(active, line, record);
    } else if (line === 'end_of_record') {
      closeSource(record);
    }
  }
  if (active !== undefined) throw new Error('Unterminated LCOV source record');
  if (!sawSource && text.trim() !== '') throw new Error('LCOV contains no source records');
  return { files, branches: details.branches, functions: details.functions, functionCalls: details.countFunctionCalls(), gaps };

  function beginSource(line: string, record: number): void {
    if (active !== undefined || line.length === 3) throw new Error(`Unexpected LCOV source at line ${record}`);
    active = normalizeLcovPath(root, line.slice(3));
    details.beginRecord();
    sawSource = true;
    ignored = excludes?.(active) ?? false;
    if (ignored) return;
    if (!sourceLines.has(active)) gaps.set(active, 'LCOV source is outside the inspected file set');
    else if (codeLines && !codeLines.has(active) && !unclassified?.has(active)) {
      gaps.set(active, 'LCOV source has no classified code lines');
    }
    else fileRecords(files, active);
  }

  function closeSource(record: number): void {
    if (active === undefined) throw new Error(`Unexpected LCOV record end at line ${record}`);
    active = undefined;
  }

  function readDetails(path: string | undefined, line: string, record: number): void {
    if (path === undefined) throw new Error(`LCOV data outside a source record at line ${record}`);
    if (ignored || !files.has(path)) return;
    details.readDetails(path, line, record);
  }

  function readLine(path: string | undefined, line: string, record: number): void {
    if (path === undefined) throw new Error(`LCOV line data outside a source record at line ${record}`);
    if (ignored) return;
    const match = /^DA:([1-9]\d*),(\d+)(?:,[^,]+)?$/.exec(line);
    const number = Number(match?.[1]);
    const hits = Number(match?.[2]);
    if (!Number.isSafeInteger(number) || !Number.isSafeInteger(hits)) throw new Error(`Invalid LCOV line data at line ${record}`);
    const file = files.get(path);
    const limit = sourceLines.get(path);
    const classified = codeLines?.get(path);
    if (limit !== undefined && number > limit) gaps.set(path, 'LCOV refers to a line outside the inspected source');
    else if (file && (!classified || classified.has(number))) addHits(file, number, hits, record);
  }
}

function normalizeLcovPath(root: string, path: string): string {
  const platform = /^(?:[a-z]:[\\/]|\\\\)/i.test(root) ? win32 : posix;
  const candidate = platform.isAbsolute(path) ? platform.relative(root, path) : path;
  if (platform.isAbsolute(candidate)) return candidate;
  return posix.normalize(platform === win32 ? candidate.replaceAll('\\', '/') : candidate);
}
