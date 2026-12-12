import { posix, win32 } from 'node:path';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { comparePaths } from '@repometry/core/internal/model/snapshot.js';
import { mergeLine, renderCoverage } from './coverage-lcov.js';
import type { Records } from './coverage-lcov.js';
import type { CoverageSource } from './go-cover.js';

export function simpleCovToLcov(text: string, input: string, source: CoverageSource): string {
  const invalid = (reason: string): never => { throw new Error('Invalid SimpleCov report ' + input + ': ' + reason); };
  let report: unknown;
  try {
    report = JSON.parse(text);
  } catch (error) {
    return invalid(error instanceof SyntaxError ? error.message : 'expected JSON');
  }
  if (!isRecord(report)) return invalid('expected an object keyed by command name');
  const resolveSource = simpleCovPaths(source);
  const files = new Map<string, Records>();
  for (const [command, result] of Object.entries(report)) {
    if (!isRecord(result) || !isRecord(result.coverage)) {
      return invalid('expected coverage for command ' + JSON.stringify(command));
    }
    for (const [name, data] of Object.entries(result.coverage)) {
      const path = resolveSource(name, invalid);
      readSourceCoverage(files, path, name, data, invalid);
    }
  }
  return renderCoverage(files);
}

function readSourceCoverage(files: Map<string, Records>, path: string, name: string, data: unknown,
  invalid: (reason: string) => never): void {
  const lines = Array.isArray(data) ? data : isRecord(data) ? data.lines : null;
  if (lines !== undefined && !Array.isArray(lines)) return invalid('expected line hits for ' + JSON.stringify(name));

  const file: Records = files.get(path) ?? { lines: new Map(), methods: [] };
  files.set(path, file);
  for (const [index, hits] of (lines ?? []).entries()) {
    if (hits === null) continue;
    if (typeof hits !== 'number' || !Number.isSafeInteger(hits) || hits < 0) {
      return invalid('invalid hit count for ' + JSON.stringify(name) + ' at source line ' + (index + 1));
    }
    mergeLine(file, { number: index + 1, hits });
  }
}

function simpleCovPaths({ root, snapshot }: CoverageSource) {
  const known = new Set([...snapshot.files.map(file => file.path), ...(snapshot.generatedExcluded ?? []),
    ...(snapshot.inventory?.map(file => file.path) ?? [])]);
  const byName = new Map<string, string[]>();
  for (const path of known) {
    const name = posix.basename(path);
    const candidates = byName.get(name) ?? [];
    candidates.push(path);
    byName.set(name, candidates);
  }
  const resolved = new Map<string, string>();
  return (name: string, invalid: (reason: string) => never): string => {
    const prior = resolved.get(name);
    if (prior !== undefined) return prior;
    if (!name || /[\r\n\0]/.test(name)) return invalid('invalid source path ' + JSON.stringify(name));
    const path = resolvePath(name, invalid);
    if (/[\r\n\0]/.test(path)) return invalid('invalid repository path ' + JSON.stringify(path));
    resolved.set(name, path);
    return path;
  };

  function resolvePath(name: string, invalid: (reason: string) => never): string {
    const rootPlatform = windowsPath(root) ? win32 : posix;
    const platform = posix.isAbsolute(name) ? posix : windowsPath(name) ? win32 : rootPlatform;
    const absolute = platform.isAbsolute(name);
    const normalized = slashes(platform.normalize(name), platform);
    if (absolute && platform === rootPlatform) {
      const local = slashes(platform.relative(root, name), platform) || '.';
      if (!outsideRepository(local)) return local;
    }
    if (!absolute && (known.has(normalized) || outsideRepository(normalized))) return normalized;

    // Absolute reports from another checkout preserve the repository-relative path as a suffix.
    const candidates = byName.get(posix.basename(normalized))?.filter(path => absolute
      ? normalized.endsWith('/' + path) : path.endsWith('/' + normalized)) ?? [];
    if (candidates.length > 1) {
      return invalid('ambiguous source ' + JSON.stringify(name) + ': ' + candidates.toSorted(comparePaths).join(', '));
    }
    return candidates[0] ?? normalized;
  }
}

function windowsPath(path: string): boolean {
  return !posix.isAbsolute(path) && win32.isAbsolute(path);
}

function slashes(path: string, platform: typeof posix): string {
  return platform === win32 ? path.replaceAll('\\', '/') : path;
}

function outsideRepository(path: string): boolean {
  return posix.isAbsolute(path) || windowsPath(path) || path === '..' || path.startsWith('../');
}
