import { posix } from 'node:path';
import { isRecord } from './plugin-data.js';
import type { SourceFile } from './source.js';
import { tomlWorkspace } from './toml-license.js';

const utf8 = new TextDecoder('utf-8', { fatal: true });

export function workspaceMembers(file: SourceFile): (directory: string) => boolean {
  try {
    const text = utf8.decode(file.bytes);
    if (file.path === 'package.json') return npmMembers(JSON.parse(text));
    if (file.path === 'composer.json') return composerMembers(JSON.parse(text));
    if (file.path === 'Cargo.toml' || file.path === 'pyproject.toml') {
      const { members, exclude } = tomlWorkspace(text, file.path === 'Cargo.toml' ? 'workspace' : 'tool.uv.workspace');
      return matchMembers(members, exclude);
    }
  } catch {
    return () => false;
  }
  return () => false;
}

function npmMembers(manifest: unknown) {
  if (!isRecord(manifest)) return () => false;
  const workspace = manifest.workspaces;
  const patterns = isRecord(workspace) ? workspace.packages : workspace;
  const declared = Array.isArray(patterns) ? patterns.filter((value): value is string => typeof value === 'string') : [];
  return matchMembers(declared.filter(pattern => !pattern.startsWith('!')), declared.flatMap(pattern => pattern.startsWith('!') ? [pattern.slice(1)] : []));
}

function composerMembers(manifest: unknown) {
  if (!isRecord(manifest)) return () => false;
  const repositories = manifest.repositories;
  const entries = Array.isArray(repositories) ? repositories : isRecord(repositories) ? Object.values(repositories) : [];
  const paths = entries.flatMap(entry => isRecord(entry) && entry.type === 'path' && typeof entry.url === 'string' ? [entry.url] : []);
  return matchMembers(paths, []);
}

function matchMembers(members: readonly string[], exclude: readonly string[]) {
  const include = workspacePatterns(members);
  const omitted = workspacePatterns(exclude);
  return (directory: string) => include.some(pattern => posix.matchesGlob(directory, pattern))
    && !omitted.some(pattern => posix.matchesGlob(directory, pattern));
}

function workspacePatterns(values: readonly string[]): string[] {
  return values.map(value => value.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')).filter(pattern =>
    pattern !== '' && !/^[A-Za-z]:|[\\\0]/.test(pattern) && pattern.split('/').every(segment => segment && segment !== '..'));
}
