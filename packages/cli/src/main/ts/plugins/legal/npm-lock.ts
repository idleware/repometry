import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import { locateJsonSpans, pointer } from '../json-spans.js';
import { declaredLicense } from '@repometry/core/internal/model/license-evidence.js';

import type { DependencySourceKind } from '@repometry/core/internal/model/dependency-inventory.js';
import type { Dependency } from './dependencies.js';

const categories = ['dev', 'optional', 'peer', 'devOptional', 'inBundle'] as const;

/** Older and unknown versions lack the supported package metadata. */
export function readNpmLock(text: string): Dependency[] | undefined {
  const lock: unknown = JSON.parse(text);
  if (!isRecord(lock)) throw new Error('The npm lockfile must be a JSON object');
  if (lock.lockfileVersion !== 2 && lock.lockfileVersion !== 3) return undefined;
  if (!isRecord(lock.packages)) throw new Error('The npm lockfile must contain a packages object');
  const dependencies = Object.entries(lock.packages).flatMap(([path, entry]) => {
    const prefix = path.lastIndexOf('node_modules/');
    if (prefix === -1 || !isRecord(entry) || entry.link === true) return [];
    const name = (typeof entry.name === 'string' ? entry.name.trim() : '') || path.slice(prefix + 'node_modules/'.length);
    if (!name) return [];
    const version = typeof entry.version === 'string' ? entry.version : undefined;
    const license = declaredLicense(entry.license ?? entry.licenses);
    return [{ at: pointer(['packages', path]), name, ...(version === undefined ? {} : { version }),
      ...(license === undefined ? {} : { license }), groups: categories.filter(category => entry[category] === true),
      ...recordedSignals(entry) }];
  });
  if (!dependencies.length) return [];
  const spans = locateJsonSpans(text, new Set(dependencies.map(({ at }) => at)), 2);
  return dependencies.map(({ at, ...dependency }) => ({ ...dependency, ...spans.get(at) ?? { line: 1, endLine: 1 } }));
}

function recordedSignals(entry: Readonly<Record<string, unknown>>) {
  const source = npmSource(entry.resolved);
  return {
    ...(source === undefined ? {} : { source }),
    ...(typeof entry.integrity === 'string' ? { hasIntegrity: entry.integrity.length > 0 } : {}),
    ...(typeof entry.hasInstallScript === 'boolean' ? { installScripts: entry.hasInstallScript } : {}),
    ...(typeof entry.deprecated === 'string' ? { deprecated: entry.deprecated } : {}),
  };
}

function npmSource(resolved: unknown): DependencySourceKind | undefined {
  if (typeof resolved !== 'string') return undefined;
  if (/^workspace:/i.test(resolved)) return 'workspace';
  if (/^file:/i.test(resolved)) return 'path';
  if (/^(?:git(?:\+[^:]+)?:|git@|ssh:)/i.test(resolved)) return 'git';
  if (/^(?:https?:\/\/)?registry\.npmjs\.org(?:\/|$)/i.test(resolved)) return 'registry';
  return /^https?:\/\//i.test(resolved) ? 'url' : undefined;
}
