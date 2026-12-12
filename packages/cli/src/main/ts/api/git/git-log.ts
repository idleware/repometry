import { spawn } from 'node:child_process';
import { gitExecutable } from './git-executable.js';
import { gitEnvironment, gitText, maxBuffer, oidPattern } from './git-process.js';

export async function resolveGitCommit(directory: string, revision: string): Promise<string> {
  let output: string;
  try {
    output = await gitText(directory, ['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`]);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const reason = /not a git repository/i.test(detail) ? `${directory} is not a Git repository` : `${revision} is not a commit in ${directory}`;
    throw new Error(process.env.REPOMETRY_DEBUG === '1' ? `${reason}\n${detail}` : reason, { cause: error });
  }
  const id = output.trim();
  if (!oidPattern.test(id)) throw new Error('Git returned an invalid commit ID');
  return id;
}

/** Commits on the first-parent line of `head` after `base`, oldest first. */
export async function firstParentRange(directory: string, base: string, head: string)
  : Promise<{ readonly base: string; readonly head: string; readonly commits: readonly string[] }> {
  const [from, to] = await Promise.all([startOf(directory, base), resolveGitCommit(directory, head)]);
  const commits = (await gitText(directory, ['rev-list', '--first-parent', '--reverse', from ? `${from}..${to}` : to])).split('\n').filter(Boolean);
  if (!commits.every(id => oidPattern.test(id))) throw new Error('Git returned an invalid commit ID');
  return { base: from, head: to, commits };
}

/** Resolve a range base; a first-parent walk such as HEAD~50 that runs past the first commit starts at the beginning, as ''. */
async function startOf(directory: string, base: string): Promise<string> {
  try {
    return await resolveGitCommit(directory, base);
  } catch (error) {
    const walk = /^(.+?)(?:~\d*|\^)+$/.exec(base);
    if (!walk || !await resolveGitCommit(directory, walk[1]!).catch(() => undefined)) throw error;
    return '';
  }
}

/** Stream the NUL-delimited fields of a Git log fed with full commit IDs. */
export async function readGitLog(directory: string, args: readonly string[], revisions: readonly string[], fieldsPerCommit: number,
  consume: (fields: readonly string[]) => void): Promise<void> {
  const ids = revisions.filter(id => oidPattern.test(id));
  if (ids.length === 0) return;
  return new Promise((resolve, reject) => {
    const child = spawn(gitExecutable(), ['--no-replace-objects', 'log', '-z', ...args, '--stdin', '--'],
      { cwd: directory, env: gitEnvironment() });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (text: string) => {
      if (stderr.length < 4096) stderr += text.slice(0, 4096 - stderr.length);
    });
    let fieldParts: string[] = [];
    let fieldBytes = 0;
    let fields: string[] = [];
    function append(text: string): void {
      fieldBytes += Buffer.byteLength(text);
      if (fieldBytes > maxBuffer) throw new Error('Git log field exceeds the output limit');
      if (text) fieldParts.push(text);
    }
    function failed(error: unknown): void {
      child.kill();
      reject(error);
    }
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      try {
        const parts = text.split('\0');
        const tail = parts.pop()!;
        for (const part of parts) {
          append(part);
          fields.push(fieldParts.join(''));
          fieldParts = [];
          fieldBytes = 0;
          if (fields.length === fieldsPerCommit) {
            consume(fields);
            fields = [];
          }
        }
        append(tail);
      } catch (error) {
        failed(error);
      }
    });
    child.stdout.on('error', failed);
    child.stderr.on('error', failed);
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code !== 0) reject(new Error(`git log failed (${signal ?? code}): ${stderr.trim()}`));
      else if (fieldBytes || fields.length) reject(new Error('Incomplete Git log record'));
      else resolve();
    });
    child.stdin.on('error', () => {});
    child.stdin.end(`${ids.join('\n')}\n`);
  });
}
