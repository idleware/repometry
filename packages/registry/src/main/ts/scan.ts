import type { RegistryLicense, RegistryRecord, RegistrySummary } from '@repometry/core/internal/model/dependency-registry.js';
import type { LicenseEvidenceFile } from '@repometry/core/internal/model/license-evidence.js';
import { comparePaths } from '@repometry/core/internal/model/snapshot.js';
import type { Answer } from './cache.js';
import { registryGet } from './http.js';
import { RegistrySession } from './lookup.js';
import type { RegistryMirrors } from './mirrors.js';
import { registryTargets } from './targets.js';

export const concurrency = 8;
export const timeBudget = 60_000;

export interface RegistryScan {
  readonly licenses: readonly RegistryLicense[];
  readonly records: readonly RegistryRecord[];
  readonly summary: RegistrySummary;
}

/**
 * Resolves what the registries know about the public dependencies: at most eight requests at a time, each with its own
 * timeout, within one time budget. What the budget does not reach stays unresolved, and the next run continues from the cache.
 */
export async function scanRegistries(files: readonly LicenseEvidenceFile[],
  { mirrors = new Map(), session = new RegistrySession(undefined, mirrors), include = () => true, budget = timeBudget, now = Date.now, version }:
  { session?: RegistrySession; include?: (path: string) => boolean; budget?: number; now?: () => number; mirrors?: RegistryMirrors; version?: string } = {}): Promise<RegistryScan> {
  const { targets, skipped } = await registryTargets(files, include, mirrors);
  const keys = [...new Map(targets.map(target => [JSON.stringify([target.ecosystem, target.name, target.version]), target])).entries()];
  const signal = AbortSignal.timeout(budget);
  const get = registryGet(signal, undefined, version);
  const answers = new Map<string, Answer>();
  let failure: string | undefined;
  const queue = keys.reverse();
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    // Cached answers still count after the budget runs out; requests then fail at once.
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      const [id, target] = next;
      try {
        answers.set(id, await session.lookup(target, get, now));
      } catch (error) {
        failure ??= error instanceof Error ? error.message : String(error);
      }
    }
  }));
  const licenses: RegistryLicense[] = [];
  const records = new Map<string, RegistryRecord>();
  let resolved = 0;
  let notFound = 0;
  for (const target of targets) {
    const id = JSON.stringify([target.ecosystem, target.name, target.version]);
    const answer = answers.get(id);
    if (answer === undefined) continue;
    if ('notFound' in answer) {
      notFound++;
      continue;
    }
    resolved++;
    records.set(id, answer.record);
    if (answer.record.license !== undefined) licenses.push({ path: target.path, id: target.id, license: answer.record.license });
  }
  const unresolved = targets.length - resolved - notFound;
  const reason = unresolved === 0 ? undefined : signal.aborted ? `The ${budget / 1000} s registry time budget ran out` : failure ?? 'Unknown error';
  return { licenses, records: [...records.values()].sort(compareRecords),
    summary: { resolved, notFound, unresolved, skipped, ...reason === undefined ? {} : { reason } } };
}

function compareRecords(left: RegistryRecord, right: RegistryRecord): number {
  return comparePaths(left.ecosystem, right.ecosystem) || comparePaths(left.name, right.name) || comparePaths(left.version, right.version);
}
