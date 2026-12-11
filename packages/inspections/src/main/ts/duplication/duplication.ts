import { findingResult } from '@repometry/core/internal/engine/author-contracts.js';
import type { Finding, FindingResult } from '@repometry/core/internal/engine/author-contracts.js';
import { bundledPlugin, pluginManifestSchema } from '@repometry/core/internal/engine/plugin-manifest.js';
import type { Plugin } from '@repometry/core/internal/engine/plugin.js';
import type { FindingLocation } from '@repometry/core/internal/model/finding.js';
import type { JsonValue } from '@repometry/core/internal/model/plugin-data.js';
import { comparePaths } from '@repometry/core/internal/model/snapshot.js';
import { lowerBound } from '@repometry/core/internal/model/source-lines.js';
import { definitions } from '@repometry/core/internal/model/measurement.js';

import { cloneSources } from '@repometry/core/internal/model/clone-source.js';
import type { Candidate, CloneSource } from '@repometry/core/internal/model/clone-source.js';
import { configuredDuplication } from '@repometry/core/internal/profile/maintainability.js';

export function duplication(options?: JsonValue): Plugin {
  const settings = configuredDuplication(options);
  const { minCodeLines, minNodes, minutesPerRepeatedLine } = settings;
  // A parser from another author may not apply the configured minimum.
  const large = options === undefined ? () => true
    : ({ codeLines, nodes }: Candidate) => codeLines >= minCodeLines && nodes >= minNodes;
  const plugin = bundledPlugin({
    schema: pluginManifestSchema, id: 'duplication', version: '1.0.0', category: 'maintainability',
    checks: [{ id: 'identical-code' }, { id: 'similar-code' }],
    create: () => ({
      produces: [{ contract: findingResult.id, persistence: 'report', metrics: [
        { id: definitions.duplicatedLines, label: 'Duplicated lines', unit: 'count', scope: 'file', aggregate: 'sum', better: 'lower',
          group: 'Maintainability' },
      ] }],
      operations: [{
        id: 'detect', role: 'inspection', inputs: { sources: cloneSources }, output: findingResult,
        execute(inputs) { return detectClones(inputs.read('sources', cloneSources), minutesPerRepeatedLine, large); },
      }],
    }),
  }, { tool: 'repometry', category: 'duplication' });
  return options === undefined ? plugin : { ...plugin, settings: options, limits: { duplication: settings } };
}

interface Occurrence { readonly candidate: Candidate; readonly path: string }

function detectClones(sources: readonly CloneSource[], minutesPerRepeatedLine: number, large: (candidate: Candidate) => boolean): FindingResult {
  const schemes = new Map<string | undefined, Map<string, Occurrence | Occurrence[]>>();
  const groups: Occurrence[][] = [];
  for (const { path, candidates, scheme } of sources) {
    let byFingerprint = schemes.get(scheme);
    if (!byFingerprint) {
      byFingerprint = new Map();
      schemes.set(scheme, byFingerprint);
    }
    for (const candidate of candidates) {
      if (!large(candidate)) continue;
      const occurrences = byFingerprint.get(candidate.similar);
      const occurrence = { candidate, path };
      if (Array.isArray(occurrences)) occurrences.push(occurrence);
      else if (occurrences === undefined) byFingerprint.set(candidate.similar, occurrence);
      else {
        const group = [occurrences, occurrence];
        byFingerprint.set(candidate.similar, group);
      }
    }
  }
  // Keep the original per-scheme and first-occurrence order for ties between schemes.
  for (const scheme of schemes.values()) {
    for (const group of scheme.values()) if (Array.isArray(group)) groups.push(group);
  }
  groups.sort((left, right) => right[0]!.candidate.nodes - left[0]!.candidate.nodes
    || comparePaths(left[0]!.candidate.similar, right[0]!.candidate.similar));
  const matched = new Map<string, Candidate[]>();
  const findings: Finding[] = [];
  for (const group of groups) {
    const fresh = group.filter(({ path, candidate: { start, end } }) => {
      const selected = matched.get(path);
      if (selected === undefined) return true;
      const index = insertionIndex(selected, start);
      return (selected[index - 1]?.end ?? -1) <= start && (selected[index]?.start ?? Infinity) >= end;
    });
    if (fresh.length < 2) continue;
    fresh.sort((left, right) => comparePaths(left.path, right.path) || left.candidate.start - right.candidate.start);
    const first = fresh[0]!;
    const identical = fresh.every(item => item.candidate.exact === first.candidate.exact);
    for (const { path, candidate } of fresh) {
      const selected = matched.get(path);
      if (selected === undefined) matched.set(path, [candidate]);
      else selected.splice(insertionIndex(selected, candidate.start), 0, candidate);
    }
    const check = identical ? 'identical-code' : 'similar-code';
    const effortMinutes = fresh.slice(1).reduce((total, occurrence) => total + occurrence.candidate.codeLines, 0) * minutesPerRepeatedLine;
    findings.push({ check, level: 'medium',
      message: `${identical ? 'Identical' : 'Similar'} code in ${fresh.length} locations`, ...location(first),
      related: fresh.slice(1).map(location), effortMinutes, value: fresh.length, anchor: first.candidate.similar });
  }

  return {
    findings,
    measurements: sources.map(({ path, codeLines }) => ({ definition: definitions.duplicatedLines, target: 'file',
      path, value: matchedLineCount(codeLines, matched.get(path)) })),
  };
}

function location({ path, candidate: { line, endLine } }: Occurrence): FindingLocation {
  return { path, line, endLine };
}

function insertionIndex(selected: readonly Candidate[], start: number): number {
  let left = 0;
  let right = selected.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (selected[middle]!.start < start) left = middle + 1;
    else right = middle;
  }
  return left;
}

function matchedLineCount(codeLines: readonly number[], matches: readonly Candidate[] | undefined): number {
  if (matches === undefined) return 0;
  let previousEnd = 0;
  let count = 0;
  for (const { line, endLine } of matches) {
    const end = lowerBound(codeLines, endLine + 1);
    if (end <= previousEnd) continue;
    count += end - Math.max(previousEnd, lowerBound(codeLines, line));
    previousEnd = end;
  }
  return count;
}
