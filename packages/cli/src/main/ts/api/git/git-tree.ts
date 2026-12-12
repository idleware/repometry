import { utf8 } from '@repometry/core/internal/model/snapshot.js';
import { gitExecutable } from './git-executable.js';
import { git, gitEnvironment, maxBuffer, oidPattern } from './git-process.js';

export async function gitWorkingTreePaths(directory: string, trackedRegular = false): Promise<readonly string[] | undefined> {
  try {
    const selection = trackedRegular ? ['--stage'] : ['--others', '--exclude-standard'];
    const { stdout } = await git(gitExecutable(), ['--no-replace-objects', 'ls-files', '--cached', ...selection, '-z', '--', '.'],
      { cwd: directory, env: { ...gitEnvironment(), LC_ALL: 'C' }, encoding: 'buffer', maxBuffer });
    const listing = utf8(stdout);
    return trackedRegular ? trackedRegularPaths(listing) : [...new Set(listing.split('\0').filter(Boolean))];
  } catch (error) {
    if (error instanceof Error && ('code' in error && error.code === 'ENOENT'
      || 'stderr' in error && /fatal: not a git repository\b/.test(String(error.stderr)))) return undefined;
    throw error;
  }
}

export function trackedRegularPaths(listing: string): string[] {
  const stagedFile = /^100(?:644|755) [a-f0-9]{40}(?:[a-f0-9]{24})? 0\t/;
  return listing.split('\0').flatMap(record => {
    const header = stagedFile.exec(record);
    return header === null ? [] : [record.slice(header[0].length)];
  });
}

export interface GitFile { readonly path: string; readonly oid: string; readonly size?: number; readonly symlink?: true }

interface GitTreeOptions {
  readonly prefix?: string;
  readonly includeSize?: boolean;
  readonly trackSymlink?: (path: string) => boolean;
  readonly objectType?: 'commit';
}

export async function gitTreeFiles(directory: string, commit: string,
  { prefix, includeSize = false, trackSymlink, objectType }: GitTreeOptions = {}): Promise<readonly GitFile[]> {
  if (!oidPattern.test(commit)) throw new Error('A full commit object ID is required');
  const args = ['--no-replace-objects', '--literal-pathspecs', 'ls-tree', '-r', '-z', '--full-tree'];
  if (includeSize) args.push('--long');
  args.push(objectType === undefined ? commit : `${commit}^{${objectType}}`);
  if (prefix !== undefined) args.push('--', prefix);
  const tree = await git(gitExecutable(), args, { cwd: directory, env: gitEnvironment(), encoding: 'buffer', maxBuffer });
  const entries: GitFile[] = [];
  for (const entry of utf8(tree.stdout).split('\0')) {
    if (!entry) continue;
    const file = parseTreeEntry(entry, trackSymlink);
    if (file) entries.push(file);
  }
  return entries;
}

function parseTreeEntry(entry: string, trackSymlink: ((path: string) => boolean) | undefined): GitFile | undefined {
  const tab = entry.indexOf('\t');
  const header = entry.slice(0, tab);
  const match = /^100(?:644|755) blob ([a-f0-9]+)(?: +([0-9]+|-))?$/.exec(header);
  const path = entry.slice(tab + 1);
  const link = !match && trackSymlink?.(path) ? /^120000 blob ([a-f0-9]+)(?: +(?:[0-9]+|-))?$/.exec(header) : null;
  const oid = match?.[1] ?? link?.[1];
  if (!oid || !oidPattern.test(oid)) return undefined;
  const size = Number(match?.[2]);
  return { path, oid, ...(Number.isSafeInteger(size) ? { size } : {}), ...(link ? { symlink: true } : {}) };
}
