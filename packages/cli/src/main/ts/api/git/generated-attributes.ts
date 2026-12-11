import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { promisify } from 'node:util';
import { utf8 } from '@repometry/core/internal/model/snapshot.js';
import { maxSourceBytes } from '@repometry/core/internal/model/source.js';
import { gitExecutable } from './git-executable.js';

const git = promisify(execFile);
const attribute = 'linguist-generated';
export const attributesFile = '.gitattributes';
export const maxAttributesFileBytes = maxSourceBytes;

export function isAttributesFile(path: string): boolean {
  return posix.basename(path) === attributesFile && !path.includes('\0')
    && path.split('/').every(part => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git');
}

/** Keep Git's answers for unchanged repository attributes across adjacent revisions. */
export class GeneratedAttributes {
  private key: string | undefined;
  private answers: Map<string, boolean | undefined> | undefined;

  async resolve(key: string, paths: () => readonly string[], files: () => readonly { path: string; bytes: Buffer }[]):
    Promise<ReadonlyMap<string, boolean | undefined> | undefined> {
    let rules: ReturnType<typeof files> | undefined;
    if (this.key !== key) {
      rules = files();
      this.answers = rules.some(({ bytes }) => bytes.includes(attribute)) ? new Map() : undefined;
      this.key = key;
    }
    const current = this.answers;
    if (current === undefined) return undefined;
    const requested = paths();
    const missing = requested.filter(path => !current.has(path));
    if (missing.length) {
      const resolved = await checkGeneratedAttributes(rules ?? files(), missing);
      for (const path of missing) current.set(path, resolved.get(path));
    }
    if (current.size > requested.length * 2) {
      this.answers = new Map(requested.map(path => [path, current.get(path)]));
    }
    return this.answers;
  }
}

/** Ask Git to resolve the snapshot's attributes from a disposable index containing only its regular .gitattributes files. */
export async function checkGeneratedAttributes(files: readonly { path: string; bytes: Buffer }[], paths: readonly string[]):
  Promise<ReadonlyMap<string, boolean>> {
  const values = new Map<string, boolean>();
  if (!paths.length || !files.some(({ bytes }) => bytes.includes(attribute))) return values;

  const root = await mkdtemp(join(tmpdir(), 'repometry-attributes-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const options = { cwd: root, env: { ...env, GIT_ATTR_NOSYSTEM: '1', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull },
    encoding: 'buffer' as const, maxBuffer: 64 * 1024 * 1024 };
  const executable = gitExecutable();
  try {
    await git(executable, ['init', '--quiet', '--template='], options);
    const names = files.map((_, index) => String(index));
    for (const [index, { path, bytes }] of files.entries()) {
      if (!isAttributesFile(path)) throw new Error('Invalid repository attributes path: ' + path);
      await writeFile(join(root, names[index]!), bytes);
    }
    const run = async (args: string[], input: string) => {
      const command = git(executable, args, options);
      command.child.stdin?.on('error', () => {});
      command.child.stdin?.end(input);
      return utf8((await command).stdout);
    };
    const ids = (await run(['hash-object', '-w', '--no-filters', '--stdin-paths'], names.join('\n') + '\n')).trimEnd().split('\n');
    if (ids.length !== files.length || !ids.every(id => /^[0-9a-f]{40,64}$/.test(id))) throw new Error('Git returned an invalid attribute blob ID');
    // Keep case-distinct paths distinct even on a case-insensitive temporary filesystem.
    const index = files.map(({ path }, position) => '100644 ' + ids[position] + '\t' + path + '\0').join('');
    await run(['-c', 'core.ignoreCase=false', 'update-index', '--add', '-z', '--index-info'], index);
    const fields = (await run(['-c', 'core.attributesFile=' + devNull, 'check-attr', '--cached', '-z', '--stdin', attribute],
      paths.join('\0') + '\0')).split('\0');
    for (let index = 0; index + 2 < fields.length; index += 3) {
      const value = fields[index + 2];
      if (value === 'set' || value === 'true') values.set(fields[index]!, true);
      if (value === 'unset' || value === 'false') values.set(fields[index]!, false);
    }
    return values;
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}
