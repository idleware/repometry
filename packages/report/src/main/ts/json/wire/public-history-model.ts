import type { Report } from '@repometry/core/internal/model/report.js';
import type { QualitySummary } from '@repometry/core/internal/model/quality-summary.js';

export interface PublicHistoryEntry {
  readonly sha: string;
  readonly generatedAt: string;
  /** Committer time of the inspected commit; absent when the inspection did not read Git history. */
  readonly committedAt?: string;
  /** First line of the commit message; absent in exports made before commit metadata was recorded. */
  readonly subject?: string;
  readonly author?: { readonly name: string };
  /** Names of the tags pointing at the commit. */
  readonly tags?: readonly string[];
  /** Commits reachable from the inspected commit, itself included; read from Git when the report is built. */
  readonly commitCount?: number;
  /** Authors of those commits, by name and email after `.mailmap`; only the count is exported. */
  readonly contributorCount?: number;
  readonly status: Report['status'];
  readonly files: number;
  readonly parsed: number;
  readonly recovered?: number;
  readonly lines: number | null;
  /** Physical lines of every file in the inspection scope, analysed or not; absent in reports saved without a file inventory. */
  readonly allLines?: number;
  readonly functions: number | null;
  readonly maxComplexity: number | null;
  readonly lineCoverage: { readonly covered: number; readonly total: number } | null;
}

/**
 * Newest first. A rebase merge gives its commits one committer time; among those the one that reaches more commits comes
 * first, since a descendant reaches every commit its ancestor reaches and itself. Without the count the SHA decides.
 */
export function compareHistoryEntries(a: PublicHistoryEntry, b: PublicHistoryEntry): number {
  return Number(b.committedAt !== undefined) - Number(a.committedAt !== undefined)
    || (b.committedAt ?? b.generatedAt).localeCompare(a.committedAt ?? a.generatedAt)
    || (b.commitCount ?? 0) - (a.commitCount ?? 0)
    || a.sha.localeCompare(b.sha);
}

export interface QualityHistory {
  readonly reports: Record<string, QualitySummary>;
}

export interface ComplexFunction {
  readonly name: string;
  readonly path: string;
  readonly line: number | null;
  readonly complexity: number;
}
