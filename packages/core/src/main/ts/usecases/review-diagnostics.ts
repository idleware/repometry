import { diagnosticCauses, groupDiagnostics } from '../model/diagnostic-text.js';
import { isRecord } from '../model/plugin-data.js';
import { count } from '../model/progress.js';
import type { ReviewReason } from '../model/pull-review.js';
import type { Diagnostic, Report } from '../model/report.js';
import type { ReviewInputs } from './review.js';

const hostOperations = new Set(['git/churn', 'source/claims']);

/** The operations that read the host's coverage input, which their stored records name as the external port `lcov`. */
function coverageImporters({ appliedConfig }: Report): ReadonlySet<unknown> {
  const records: unknown[] = Array.isArray(appliedConfig.operations) ? appliedConfig.operations : [];
  return new Set(records.flatMap(record => isRecord(record) && isRecord(record.inputs)
    && Object.values(record.inputs).some(input => isRecord(input) && input.external === 'lcov') ? [record.key] : []));
}

/**
 * Failures on the head only leave the check unmeasured. Failures on both sides, and skipped large files, are notes; an
 * operation's failures on files outside the change share one.
 */
export function diagnoseReview({ base, head, changes }: ReviewInputs): { unmeasured: ReviewReason[]; notes: ReviewReason[] } {
  const changed = new Set(changes.files.flatMap(file => file.path === null ? [] : [file.path]));
  const failedOnBase = new Set(base.diagnostics.filter(failing).map(({ operation }) => operation));
  const coverageImports = coverageImporters(head);
  const groups = { unmeasured: [] as ReviewReason[], notes: [] as ReviewReason[], outside: [] as ReviewReason[] };
  for (const diagnostic of diagnosticCauses(head.diagnostics)) {
    const group = diagnosticGroup(diagnostic, changed, failedOnBase, coverageImports);
    if (group === undefined) continue;
    groups[group].push({ operation: diagnostic.operation, ...diagnostic.path === undefined ? {} : { path: diagnostic.path },
      message: diagnostic.message });
  }
  const { unmeasured, notes, outside } = groups;
  const unchanged = groupDiagnostics(outside, ({ operation }) => operation ?? '').map(({ first, size }) => size === 1 ? first
    : { operation: first.operation, message: `Failed on ${count(size)} files outside this change` });
  return { unmeasured, notes: [...notes, ...unchanged] };
}

function diagnosticGroup(diagnostic: Diagnostic, changed: ReadonlySet<string>,
  failedOnBase: ReadonlySet<string>, coverageImports: ReadonlySet<unknown>): 'unmeasured' | 'notes' | 'outside' | undefined {
  const { operation, path } = diagnostic;
  if (operation === 'source/claims') return path !== undefined && changed.has(path) ? 'notes' : undefined;
  if (hostOperations.has(operation) || coverageImports.has(operation) || !failing(diagnostic)) return undefined;
  if (!failedOnBase.has(operation) || (path !== undefined && changed.has(path))) return 'unmeasured';
  return path === undefined ? 'notes' : 'outside';
}

function failing(diagnostic: Diagnostic): boolean {
  return diagnostic.state === 'failed' || diagnostic.state === 'blocked';
}
