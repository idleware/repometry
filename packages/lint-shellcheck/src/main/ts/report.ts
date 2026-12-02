import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { Finding } from '@repometry/core';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { scannerText as text } from '@repometry/core/internal/model/scanner-import.js';

type Entry = { readonly path: string; readonly check: string; readonly level: Finding['level']; readonly message: string;
  readonly line?: number; readonly endLine?: number; readonly column: number };

/**
 * Repometry's findings from a `shellcheck --format=json1` report on the scripts the plugin wrote to `directory`, for the
 * given repository paths. `local` takes the temporary folder out of a message.
 */
export function shellcheckFindings(stdout: string, directory: string, paths: ReadonlySet<string>, local: (text: string) => string = text => text): Finding[] {
  let report: unknown;
  try {
    report = JSON.parse(stdout);
  } catch {
    throw new Error('shellcheck printed output that is not a JSON report');
  }
  if (!isRecord(report) || !Array.isArray(report.comments)) throw new Error('shellcheck printed a JSON report without comments');
  const entries = report.comments.flatMap(comment => {
    const entry = isRecord(comment) ? readEntry(comment, directory, local) : undefined;
    return entry && paths.has(entry.path) ? [entry] : [];
  });
  entries.sort((a, b) => compare(a.path, b.path) || (a.line ?? 0) - (b.line ?? 0) || a.column - b.column
    || compare(a.check, b.check) || compare(a.message, b.message));
  return entries.map(({ path, check, level, message, line, endLine }) =>
    ({ check, level, message, path, ...(line === undefined ? {} : { line, endLine: endLine! }) }));
}

function readEntry(comment: Record<string, unknown>, directory: string, local: (text: string) => string): Entry | undefined {
  const path = repositoryPath(comment.file, directory);
  const message = text(comment.message);
  const code = comment.code;
  if (path === undefined || message === undefined || !index(code)) return undefined;
  const line = index(comment.line) && comment.line > 0 ? comment.line : undefined;
  return { path, check: 'SC' + code, level: level(comment.level), message: local(message), column: index(comment.column) ? comment.column : 0,
    ...(line === undefined ? {} : { line, endLine: index(comment.endLine) && comment.endLine >= line ? comment.endLine : line }) };
}

/** shellcheck's error is high, its warning medium, and its info and style low. */
function level(severity: unknown): Finding['level'] {
  switch (severity) {
    case 'error': return 'high';
    case 'warning': return 'medium';
    case 'info':
    case 'style': return 'low';
    default: return 'unknown';
  }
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
