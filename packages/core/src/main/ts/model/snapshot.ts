import { createHash } from 'node:crypto';
import { isRecord } from './plugin-data.js';
import { sourceLineBreaks } from './source-lines.js';
import type { DataContract } from '../engine/plugin.js';

import type { SourceFile, SourceSnapshot } from './source.js';
export type { Subject, SourceFile, SourceSnapshot } from './source.js';

export const sourceFile: DataContract<SourceFile> = {
  id: 'repometry.source-file/v1',
  accepts: (value): value is SourceFile => isRecord(value) && typeof value.path === 'string' && value.bytes instanceof Uint8Array,
};

export const sourceFiles: DataContract<readonly SourceFile[]> = {
  id: 'repometry.source-files/v1',
  accepts: (value): value is readonly SourceFile[] => Array.isArray(value) && value.every(sourceFile.accepts),
};

export const sourceDirectoriesExcluded = ['.git', '.repometry', 'node_modules', 'target'] as const;
const excluded = new Set<string>(sourceDirectoriesExcluded);

export function isExcludedDirectory(name: string): boolean {
  return excluded.has(name);
}

export function digest(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function utf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

export function physicalLines(text: string): number {
  if (text === '') return 0;
  return text.split(sourceLineBreaks).length - Number(text.endsWith('\n') || text.endsWith('\r'));
}

export function sourceLineCounts(files: readonly SourceFile[]): ReadonlyMap<string, number> {
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  return new Map(files.map(file => [file.path, physicalLines(decoder.decode(file.bytes))]));
}

export function textLineCount(bytes: Uint8Array): number | null {
  if (bytes.includes(0)) return null;
  try {
    return physicalLines(utf8(bytes));
  } catch {
    return null;
  }
}

export function comparePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function workingSnapshot(files: SourceFile[], supplementalFiles: SourceFile[] = [],
  projectManifests: SourceFile[] = [], generatedExcluded?: string[]): SourceSnapshot {
  const byPath = (left: SourceFile, right: SourceFile) => comparePaths(left.path, right.path);
  files.sort(byPath);
  supplementalFiles.sort(byPath);
  const sourcePaths = new Set(files.map(file => file.path));
  const manifests = projectManifests.filter(file => !sourcePaths.has(file.path));
  const inputs = manifests.length ? [...files, ...manifests].sort(byPath) : files;
  const fingerprints = inputs.map(file => [file.path, digest(file.bytes)]);
  generatedExcluded?.sort(comparePaths);
  const id = digest(JSON.stringify(generatedExcluded?.length ? { fingerprints, generatedExcluded } : fingerprints));
  return { subject: { kind: 'working-tree', id }, files, ...(generatedExcluded ? { generatedExcluded } : {}),
    ...(supplementalFiles.length ? { supplementalFiles } : {}),
    ...(projectManifests.length ? { projectManifests } : {}) };
}
