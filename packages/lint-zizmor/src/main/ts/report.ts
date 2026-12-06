import { comparePaths } from '@repometry/core/internal/model/snapshot.js';
import { lintPath } from '@repometry/tool-process/internal/lint-snapshot.js';
import type { Finding } from '@repometry/core';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { scannerText as text } from '@repometry/core/internal/model/scanner-import.js';

type Entry = { readonly path: string; readonly check: string; readonly level: Finding['level']; readonly message: string;
  readonly line: number; readonly endLine: number };

/**
 * Repometry's findings from a `zizmor --format json` report on the files the plugin wrote to `directory`, for the given
 * repository paths. Each finding sits at its primary location. `local` takes the temporary folder out of a message.
 */
export function zizmorFindings(stdout: string, directory: string, paths: ReadonlySet<string>, local: (text: string) => string = text => text): Finding[] {
  let report: unknown;
  try {
    report = JSON.parse(stdout);
  } catch {
    throw new Error('zizmor printed output that is not a JSON report');
  }
  if (!Array.isArray(report)) throw new Error('zizmor printed a JSON report that is not a list of findings');
  const entries = report.flatMap(finding => {
    const entry = isRecord(finding) ? readEntry(finding, directory, local) : undefined;
    return entry && paths.has(entry.path) ? [entry] : [];
  });
  entries.sort((a, b) => comparePaths(a.path, b.path) || a.line - b.line || comparePaths(a.check, b.check) || comparePaths(a.message, b.message));
  return entries.map(({ path, check, level, message, line, endLine }) => ({ check, level, message, path, line, endLine }));
}

function readEntry(finding: Record<string, unknown>, directory: string, local: (text: string) => string): Entry | undefined {
  const check = text(finding.ident);
  const description = text(finding.desc);
  if (check === undefined || description === undefined || finding.ignored === true || !Array.isArray(finding.locations)) return undefined;
  const primary = finding.locations.find(location => isRecord(location) && isRecord(location.symbolic) && location.symbolic.kind === 'Primary');
  if (!isRecord(primary) || !isRecord(primary.symbolic) || !isRecord(primary.concrete)) return undefined;
  const { symbolic, concrete } = primary;
  const key = isRecord(symbolic.key) && isRecord(symbolic.key.Local) ? symbolic.key.Local : undefined;
  const path = lintPath(text(key?.verbatim_path), directory);
  const location = isRecord(concrete.location) ? concrete.location : undefined;
  const start = row(location?.start_point);
  if (path === undefined || start === undefined) return undefined;
  const end = row(location?.end_point);
  const annotation = text(symbolic.annotation);
  const line = start + 1;
  return { path, check, level: level(isRecord(finding.determinations) ? finding.determinations.severity : undefined),
    message: local(annotation === undefined ? description : `${description}: ${annotation}`),
    line, endLine: end === undefined || end + 1 < line ? line : end + 1 };
}

/** zizmor's High is high, its Medium medium, and its Low and Informational low. */
function level(severity: unknown): Finding['level'] {
  switch (severity) {
    case 'High': return 'high';
    case 'Medium': return 'medium';
    case 'Low':
    case 'Informational': return 'low';
    default: return 'unknown';
  }
}

/** The 0-based row of a zizmor point. */
function row(point: unknown): number | undefined {
  if (!isRecord(point)) return undefined;
  const value = point.row;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
