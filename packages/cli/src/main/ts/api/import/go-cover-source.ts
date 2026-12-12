import { lstat, readFile } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';
import { comparePaths, sourceLineCounts } from '@repometry/core/internal/model/snapshot.js';
import type { SourceSnapshot } from '@repometry/core/internal/model/source.js';

export interface CoverageSource {
  readonly root: string;
  readonly snapshot: SourceSnapshot;
  readonly readCommittedManifest?: (path: string) => Promise<string>;
}

export interface GoSource {
  readonly lines: ReadonlyMap<string, number>;
  path(input: string): string;
}

export async function goCoverSource(source: CoverageSource): Promise<GoSource> {
  const { root, snapshot } = source;
  const lines = sourceLineCounts(snapshot.files.filter(({ path }) => path.endsWith('.go')));
  const known = new Set([...lines.keys(), ...(snapshot.generatedExcluded ?? []),
    ...(snapshot.inventory?.map(({ path }) => path) ?? [])]);
  const modules = await goModules(source, known);
  const platform = win32.isAbsolute(root) && !posix.isAbsolute(root) ? win32 : posix;
  return {
    lines,
    path(input) {
      const path = platform === win32 ? input.replaceAll('\\', '/') : input;
      if (platform.isAbsolute(path)) {
        const relative = platform.relative(root, path) || '.';
        return platform === win32 ? relative.replaceAll('\\', '/') : relative;
      }
      const relative = posix.normalize(path);
      if (path.startsWith('./') || relative.startsWith('../') || win32.isAbsolute(path)) return relative;
      const candidates = new Set(modules.flatMap(({ directory, module }) => relative.startsWith(`${module}/`)
        ? [posix.join(directory, relative.slice(module.length + 1))] : []));
      const matches = [...new Set([relative, ...candidates])].filter(candidate => known.has(candidate));
      if (matches.length > 1) throw new Error(`Ambiguous Go coverprofile source ${JSON.stringify(input)}: ${matches.sort(comparePaths).join(', ')}`);
      // Keep an unresolved import path so the normal coverage pipeline can report the missing source.
      return matches[0] ?? (candidates.size === 1 ? [...candidates][0]! : relative);
    },
  };
}

async function goModules({ root, snapshot, readCommittedManifest }: CoverageSource, known: ReadonlySet<string>) {
  const { subject } = snapshot;
  const manifests = subject.kind === 'commit' ? committedManifests(known) : workingManifests(known);
  const modules = await Promise.all(manifests.map(async path => {
    const text = subject.kind === 'commit'
      ? await readCommittedManifest?.(path) ?? '' : await workingManifest(join(root, path));
    return { directory: posix.dirname(path), module: modulePath(text) };
  }));
  return modules.flatMap(({ directory, module }) => module === undefined ? [] : [{ directory, module }]);
}

function committedManifests(known: ReadonlySet<string>): string[] {
  const manifests: string[] = [];
  for (const path of known) if (posix.basename(path) === 'go.mod') manifests.push(path);
  return manifests;
}

function workingManifests(known: ReadonlySet<string>): string[] {
  const manifests = new Set(['go.mod']);
  for (const path of known) {
    if (!path.endsWith('.go')) continue;
    for (let directory = posix.dirname(path); directory !== '.'; directory = posix.dirname(directory)) {
      const manifest = posix.join(directory, 'go.mod');
      if (manifests.has(manifest)) break;
      manifests.add(manifest);
    }
  }
  return [...manifests];
}

async function workingManifest(path: string): Promise<string> {
  try {
    return (await lstat(path)).isFile() ? await readFile(path, 'utf8') : '';
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return '';
    throw error;
  }
}

function modulePath(text: string): string | undefined {
  let grouped = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    if (line === '') continue;
    const value = grouped ? line : /^module[ \t]+(.+)$/.exec(line)?.[1];
    if (value === undefined) continue;
    if (value === '(') {
      grouped = true;
      continue;
    }
    const path = value.replace(/^"([^"]*)"$|^`([^`]*)`$/, '$1$2');
    if (/^[A-Za-z0-9_.~-]+(?:\/[A-Za-z0-9_.~-]+)*$/.test(path) && !path.split('/').some(part => part === '.' || part === '..')) {
      return path;
    }
    return undefined;
  }
}
