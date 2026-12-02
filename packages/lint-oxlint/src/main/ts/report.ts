import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { Finding } from '@repometry/core';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { scannerText as text } from '@repometry/core/internal/model/scanner-import.js';

type Span = { readonly line: number; readonly offset: number; readonly length: number };
type Entry = { readonly path: string; readonly check: string; readonly level: Finding['level']; readonly message: string; readonly span?: Span };

/** Repometry's findings from an `oxlint --format json` report on the files the plugin wrote to `directory`, by repository path. */
export function oxlintFindings(stdout: string, directory: string, files: ReadonlyMap<string, Uint8Array>): Finding[] {
  let report: unknown;
  try {
    report = JSON.parse(stdout);
  } catch {
    throw new Error('oxlint printed output that is not a JSON report');
  }
  if (!isRecord(report) || !Array.isArray(report.diagnostics)) throw new Error('oxlint printed a JSON report without diagnostics');
  const entries = report.diagnostics.flatMap(diagnostic => {
    const entry = isRecord(diagnostic) ? readEntry(diagnostic, directory) : undefined;
    return entry && files.has(entry.path) ? [entry] : [];
  });
  // oxlint lints on several threads, so its report order varies from run to run.
  entries.sort((a, b) => compare(a.path, b.path) || (a.span?.offset ?? -1) - (b.span?.offset ?? -1)
    || compare(a.check, b.check) || compare(a.message, b.message));
  const parseErrors = new Set<string>();
  return entries.flatMap(({ path, check, level, message, span }) => {
    // As in an imported ESLint report, a file that does not parse gives one finding.
    if (check === parseError && parseErrors.has(path)) return [];
    if (check === parseError) parseErrors.add(path);
    return [{ check, level, message, path, ...(span ? { line: span.line, endLine: lastLine(files.get(path)!, span) } : {}) }];
  });
}

const parseError = 'parse-error';

function readEntry(diagnostic: Record<string, unknown>, directory: string): Entry | undefined {
  const path = repositoryPath(diagnostic.filename, directory);
  const message = text(diagnostic.message);
  if (path === undefined || message === undefined) return undefined;
  // A diagnostic without a rule is the parser's.
  const span = location(diagnostic.labels);
  return { path, check: text(diagnostic.code) ?? parseError, level: level(diagnostic.severity), message, ...(span ? { span } : {}) };
}

/** Levels as Repometry maps an imported ESLint report: an error is high, a warning medium. */
function level(severity: unknown): Finding['level'] {
  return severity === 'error' ? 'high' : severity === 'warning' ? 'medium' : 'unknown';
}

function location(labels: unknown): Span | undefined {
  const first: unknown = Array.isArray(labels) ? labels[0] : undefined;
  const span = isRecord(first) && isRecord(first.span) ? first.span : undefined;
  if (!span || !index(span.line) || span.line < 1 || !index(span.offset) || !index(span.length)) return undefined;
  return { line: span.line, offset: span.offset, length: span.length };
}

/** The line where a span ends. oxlint gives the line where it starts, and its offset and length in UTF-8 bytes. */
function lastLine(bytes: Uint8Array, { line, offset, length }: Span): number {
  const end = Math.min(bytes.length, offset + length - 1);
  let last = line;
  for (let at = offset; at < end; at++) if (bytes[at] === 0x0a) last++;
  return last;
}

function repositoryPath(filename: unknown, directory: string): string | undefined {
  const value = text(filename);
  if (value === undefined) return undefined;
  const path = relative(directory, resolve(directory, value));
  if (!path || isAbsolute(path) || path.split(sep)[0] === '..') return undefined;
  return path.split(sep).join('/');
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function index(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
