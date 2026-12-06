import { comparePaths } from '@repometry/core/internal/model/snapshot.js';
import { lintPath } from '@repometry/tool-process/internal/lint-snapshot.js';
import type { Finding } from '@repometry/core';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { scannerText as text } from '@repometry/core/internal/model/scanner-import.js';

type Entry = { readonly path: string; readonly check: string; readonly message: string; readonly line?: number; readonly column: number };

/**
 * Repometry's findings from an `actionlint -format '{{json .}}'` report on the workflows the plugin wrote to `directory`, for
 * the given repository paths. actionlint has no severities, so every issue is medium. `local` takes the temporary folder out
 * of a message.
 */
export function actionlintFindings(stdout: string, directory: string, paths: ReadonlySet<string>, local: (text: string) => string = text => text): Finding[] {
  let report: unknown;
  try {
    report = JSON.parse(stdout);
  } catch {
    throw new Error('actionlint printed output that is not a JSON report');
  }
  if (!Array.isArray(report)) throw new Error('actionlint printed a JSON report that is not a list of errors');
  const entries = report.flatMap(error => {
    const entry = isRecord(error) ? readEntry(error, directory, local) : undefined;
    return entry && paths.has(entry.path) ? [entry] : [];
  });
  entries.sort((a, b) => comparePaths(a.path, b.path) || (a.line ?? 0) - (b.line ?? 0) || a.column - b.column
    || comparePaths(a.check, b.check) || comparePaths(a.message, b.message));
  return entries.map(({ path, check, message, line }) =>
    ({ check, level: 'medium' as const, message, path, ...(line === undefined ? {} : { line, endLine: line }) }));
}

function readEntry(error: Record<string, unknown>, directory: string, local: (text: string) => string): Entry | undefined {
  const path = lintPath(text(error.filepath), directory);
  const check = text(error.kind);
  const message = text(error.message);
  if (path === undefined || check === undefined || message === undefined) return undefined;
  return { path, check, message: local(message), column: index(error.column) ? error.column : 0,
    ...(index(error.line) && error.line > 0 ? { line: error.line } : {}) };
}

function index(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
