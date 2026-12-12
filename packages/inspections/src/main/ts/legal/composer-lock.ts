import { isRecord } from '@repometry/core/internal/inspection-plugin.js';
import { locateJsonSpans, pointer } from '@repometry/lockparse/internal/json-spans.js';
import type { composerEvidence } from '@repometry/lockparse';
import type { Dependency } from './dependencies.js';

export function readComposerLock(text: string, evidence: typeof composerEvidence): Dependency[] {
  const lock: unknown = JSON.parse(text);
  if (!isRecord(lock) || !Array.isArray(lock.packages)
    || (lock['packages-dev'] != null && !Array.isArray(lock['packages-dev']))) {
    throw new Error('The Composer lockfile must contain packages and a packages-dev array when present');
  }
  const packages = Object.entries({ packages: lock.packages, 'packages-dev': lock['packages-dev'] ?? [] })
    .flatMap(([section, entries]) => entries.flatMap((entry: unknown, index: number) => {
      if (!isRecord(entry) || typeof entry.name !== 'string' || !entry.name.trim()) return [];
      const { source, ...recorded } = evidence(entry);
      return [{ at: pointer([section, index]), name: entry.name, groups: [section],
        ...(typeof entry.version === 'string' ? { version: entry.version } : {}),
        ...recorded, ...(source === 'unknown' ? {} : { source }) }];
    }));
  if (packages.length === 0) return [];
  const spans = locateJsonSpans(text, new Set(packages.map(({ at }) => at)), 2);
  return packages.map(({ at, ...entry }) => ({ ...entry, ...spans.get(at) ?? { line: 1, endLine: 1 } }));
}
