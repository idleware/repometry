import { findingResult } from '@repometry/core/internal/engine/author-contracts.js';
import type { Finding, FindingResult } from '@repometry/core/internal/engine/author-contracts.js';
import { bundledPlugin, pluginManifestSchema } from '@repometry/core/internal/engine/plugin-manifest.js';
import type { Plugin } from '@repometry/core/internal/engine/plugin.js';
import type { FindingLocation } from '@repometry/core/internal/model/finding.js';
import type { JsonValue } from '@repometry/core/internal/model/plugin-data.js';
import { comparePaths } from '@repometry/core/internal/model/snapshot.js';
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

interface Occurrence extends Candidate { readonly path: string }

function detectClones(sources: readonly CloneSource[], minutesPerRepeatedLine: number, large: (candidate: Candidate) => boolean): FindingResult {
  const schemes = new Map<string | undefined, Map<string, Occurrence[]>>();
  for (const { path, candidates, scheme } of sources) {
    let byFingerprint = schemes.get(scheme);
    if (!byFingerprint) {
      byFingerprint = new Map();
      schemes.set(scheme, byFingerprint);
    }
    for (const candidate of candidates) {
      if (!large(candidate)) continue;
      const occurrences = byFingerprint.get(candidate.similar);
      const occurrence = { ...candidate, path };
      if (occurrences) occurrences.push(occurrence);
      else byFingerprint.set(candidate.similar, [occurrence]);
    }
  }
  const groups = [...schemes.values()].flatMap(byFingerprint => [...byFingerprint.values()].filter(group => group.length > 1))
    .sort((left, right) => right[0]!.nodes - left[0]!.nodes || comparePaths(left[0]!.similar, right[0]!.similar));
  const matched = new Map(sources.map(source => [source.path, [] as Occurrence[]]));
  const findings: Finding[] = [];
  for (const group of groups) {
    const fresh = group.filter(occurrence => {
      const selected = matched.get(occurrence.path)!;
      const index = insertionIndex(selected, occurrence.start);
      return (selected[index - 1]?.end ?? -1) <= occurrence.start && (selected[index]?.start ?? Infinity) >= occurrence.end;
    });
    if (fresh.length < 2) continue;
    fresh.sort((left, right) => comparePaths(left.path, right.path) || left.start - right.start);
    const first = fresh[0]!;
    const identical = fresh.every(item => item.exact === first.exact);
    for (const occurrence of fresh) {
      const selected = matched.get(occurrence.path)!;
      selected.splice(insertionIndex(selected, occurrence.start), 0, occurrence);
    }
    const check = identical ? 'identical-code' : 'similar-code';
    const effortMinutes = fresh.slice(1).reduce((total, occurrence) => total + occurrence.codeLines, 0) * minutesPerRepeatedLine;
    findings.push({ check, level: 'medium',
      message: `${identical ? 'Identical' : 'Similar'} code in ${fresh.length} locations`, ...location(first),
      related: fresh.slice(1).map(location), effortMinutes, value: fresh.length, anchor: first.similar });
  }

  return {
    findings,
    measurements: sources.map(({ path, codeLines }) => ({ definition: definitions.duplicatedLines, target: 'file',
      path, value: matchedLineCount(codeLines, matched.get(path)!) })),
  };
}

function location({ path, line, endLine }: Occurrence): FindingLocation {
  return { path, line, endLine };
}

function insertionIndex(selected: readonly Occurrence[], start: number): number {
  let left = 0;
  let right = selected.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (selected[middle]!.start < start) left = middle + 1;
    else right = middle;
  }
  return left;
}

function matchedLineCount(codeLines: readonly number[], matches: readonly Occurrence[]): number {
  let index = 0;
  let count = 0;
  for (const line of codeLines) {
    while (index < matches.length && matches[index]!.endLine < line) index++;
    const match = matches[index];
    if (match && match.line <= line) count++;
  }
  return count;
}
