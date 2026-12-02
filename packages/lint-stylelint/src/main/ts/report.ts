import type { Finding } from '@repometry/core';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { scannerText as text } from '@repometry/core/internal/model/scanner-import.js';

export interface LintFailure { readonly path: string; readonly error: string }

/** Findings from the batch's results, for the given paths, the files Stylelint could not lint, and its invalid option warnings. */
export function stylelintFindings(stdout: string, paths: ReadonlySet<string>): { findings: Finding[]; failures: LintFailure[]; invalidOptions: string[] } {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    throw new Error('stylelint printed output that is not a JSON report');
  }
  if (isRecord(value) && text(value.error) !== undefined) throw new Error('stylelint could not load: ' + value.error);
  if (!Array.isArray(value)) throw new Error('stylelint printed a JSON report that is not a list of files');
  const findings: Finding[] = [];
  const failures: LintFailure[] = [];
  const invalidOptions = new Set<string>();
  for (const entry of value) {
    const path = isRecord(entry) ? text(entry.path) : undefined;
    if (path === undefined || !paths.has(path)) continue;
    const error = text(entry.error);
    if (error !== undefined) failures.push({ path, error });
    if (Array.isArray(entry.warnings)) findings.push(...sorted(entry.warnings).flatMap((warning: unknown) => stylelintFinding(warning, path)));
    if (Array.isArray(entry.invalidOptions)) for (const option of entry.invalidOptions) if (text(option) !== undefined) invalidOptions.add(option);
  }
  return { findings, failures, invalidOptions: [...invalidOptions] };
}

/** A file's warnings in the order Stylelint's own formatters print them: those without a line first, then by line and column. */
function sorted(warnings: readonly unknown[]): unknown[] {
  const position = (warning: unknown, key: 'line' | 'column') => isRecord(warning) && index(warning[key]) ? warning[key] : 0;
  return [...warnings].sort((a, b) => position(a, 'line') - position(b, 'line') || position(a, 'column') - position(b, 'column'));
}

/** One Stylelint warning. Its text ends with the rule in parentheses, which Stylelint's own formatters leave out. */
function stylelintFinding(value: unknown, path: string): Finding[] {
  const message = isRecord(value) ? text(value.text) : undefined;
  if (!isRecord(value) || message === undefined) return [];
  const check = text(value.rule) ?? '(unclassified)';
  const suffix = ` (${check})`;
  return [{ check, level: value.severity === 'error' ? 'high' : value.severity === 'warning' ? 'medium' : 'unknown',
    message: message.endsWith(suffix) && message.length > suffix.length ? message.slice(0, -suffix.length) : message,
    path, ...range(value.line, value.endLine) }];
}

function range(first: unknown, last: unknown): { line?: number; endLine?: number } {
  if (!index(first) || first === 0) return {};
  return { line: first, endLine: index(last) && last >= first ? last : first };
}

function index(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
