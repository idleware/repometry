// Dependency inventories as the export writes them, an index and its parts, for tests that serve or read them.
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { decodeDependencyAsset, dependencyIndexSchema, dependencyParts } from '@repometry/report/internal/json/wire/dependency-table.js';
import { encodeDependencyAsset } from '@repometry/report/internal/json/wire/encode-dependency-table.js';
import type { DependencyFiles } from '@repometry/report/internal/json/wire/encode-dependency-table.js';
import type { DependencyAsset } from '@repometry/report/internal/json/wire/inspection-details-model.js';

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export function encodeDependencies(asset: DependencyAsset): DependencyFiles {
  return encodeDependencyAsset(asset, sha256);
}

/** Every file's text together, for tests that look for what must never be written. */
export function dependencyText({ index, parts }: DependencyFiles): string {
  return [index, ...parts.values()].join('');
}

export function decodeDependencies({ index, parts }: DependencyFiles): DependencyAsset {
  return decodeDependencyAsset(index, parts);
}

/** The viewer's requests for the parts, by the path it fetches them at beside an index in `dependencies/`. */
export function partResponses(...files: readonly DependencyFiles[]): Map<string, () => Response> {
  return new Map(files.flatMap(({ parts }) => [...parts].map(([name, text]) => [`./dependencies/${name}.tsv`, () => new Response(text)] as const)));
}

/** A fetch that serves the parts of `files` at their paths and the index at any other path. */
export function servedInventory(files: DependencyFiles): (path: string) => Response {
  const parts = partResponses(files);
  return path => parts.get(path)?.() ?? new Response(files.index);
}

/** Every inventory an export holds, each index decoded with its parts. */
export async function exportedInventories(folder: string): Promise<DependencyAsset[]> {
  const directory = join(folder, 'dependencies');
  const texts = new Map(await Promise.all((await readdir(directory)).map(async name =>
    [name.replace(/\.tsv$/, ''), await readFile(join(directory, name), 'utf8')] as const)));
  return [...texts.values()].filter(text => text.startsWith(dependencyIndexSchema + '\n')).map(index =>
    decodeDependencyAsset(index, new Map(dependencyParts(index).map(name => [name, texts.get(name)!]))));
}
