import type { Finding } from '@repometry/core';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { scannerText as text } from '@repometry/core/internal/model/scanner-import.js';

export interface LintFailure { readonly path: string; readonly error: string }

/** Findings from the batch's results, for the given paths, and the files ESLint could not lint. */
export function eslintFindings(stdout: string, paths: ReadonlySet<string>): { findings: Finding[]; failures: LintFailure[] } {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    throw new Error('eslint printed output that is not a JSON report');
  }
  if (isRecord(value) && text(value.error) !== undefined) throw new Error('eslint could not load: ' + value.error);
  if (!Array.isArray(value)) throw new Error('eslint printed a JSON report that is not a list of files');
  const findings: Finding[] = [];
  const failures: LintFailure[] = [];
  for (const entry of value) {
    const path = isRecord(entry) ? text(entry.path) : undefined;
    if (path === undefined || !paths.has(path)) continue;
    const error = text(entry.error);
    if (error !== undefined) failures.push({ path, error });
    else if (Array.isArray(entry.messages)) findings.push(...entry.messages.flatMap((message: unknown) => eslintFinding(message, path)));
  }
  return { findings, failures };
}

/** One ESLint message as Repometry imports it from an ESLint JSON report with `--import eslint=FILE`. */
export function eslintFinding(value: unknown, path: string): Finding[] {
  const message = isRecord(value) ? text(value.message) : undefined;
  if (!isRecord(value) || message === undefined) return [];
  return [{ check: text(value.ruleId) ?? (value.fatal === true ? 'parse-error' : '(unclassified)'),
    level: value.severity === 2 ? 'high' : value.severity === 1 ? 'medium' : 'unknown',
    message, path, ...range(value.line, value.endLine) }];
}

function range(first: unknown, last: unknown): { line?: number; endLine?: number } {
  if (!index(first) || first === 0) return {};
  return { line: first, endLine: index(last) && last >= first ? last : first };
}

function index(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
