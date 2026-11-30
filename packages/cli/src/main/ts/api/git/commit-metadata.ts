import { gitText } from './git.js';
import type { CommitMetadata, ReadCommitMetadata } from '../../report/json/projections/commit-summary.js';

export function commitMetadataReader(repository: string): ReadCommitMetadata {
  return async revisions => {
    const result = new Map<string, CommitMetadata>();
    for (let start = 0; start < revisions.length; start += 128) {
      const batch = revisions.slice(start, start + 128);
      const log = await gitText(repository, ['log', '--ignore-missing', '--no-walk=unsorted', '-z', '--no-show-signature',
        '--format=%H%x00%cI%x00%an%x00%ae%x00%B', ...batch, '--']);
      const fields = log.split('\0');
      for (let index = 0; index + 4 < fields.length; index += 5) {
        const [sha, date, name, email, message] = fields.slice(index, index + 5) as [string, string, string, string, string];
        const time = Date.parse(date);
        result.set(sha, { ...(Number.isFinite(time) ? { committedAt: new Date(time).toISOString() } : {}),
          subject: message.split(/\r?\n/, 1)[0]!, author: { name, email } });
      }
    }
    const requested = new Set(revisions);
    for (const [sha, tags] of await tagsByCommit(repository)) {
      if (requested.has(sha)) result.set(sha, { ...result.get(sha), tags });
    }
    for (const [sha, commitCount] of await commitCounts(repository, [...result.keys()])) {
      result.set(sha, { ...result.get(sha), commitCount });
    }
    return result;
  };
}

/** How many commits each commit reaches, itself included. A shallow clone would undercount, so it gives none. */
async function commitCounts(repository: string, commits: readonly string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if ((await gitText(repository, ['rev-parse', '--is-shallow-repository'])).trim() !== 'false') return counts;
  const queue = [...commits];
  await Promise.all(Array.from({ length: Math.min(8, queue.length) }, async () => {
    for (let sha = queue.pop(); sha !== undefined; sha = queue.pop()) {
      const count = Number((await gitText(repository, ['rev-list', '--count', sha, '--'])).trim());
      if (Number.isSafeInteger(count) && count > 0) counts.set(sha, count);
    }
  }));
  return counts;
}

async function tagsByCommit(repository: string): Promise<Map<string, string[]>> {
  const refs = await gitText(repository, ['show-ref', '--tags', '--dereference']).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 1) return '';
    throw error;
  });
  const tags = new Map<string, string>();
  for (const line of refs.split('\n')) {
    const match = /^([a-f0-9]+) refs\/tags\/(.+?)(?:\^\{\})?$/.exec(line);
    if (match) tags.set(match[2]!, match[1]!);
  }
  const result = new Map<string, string[]>();
  for (const tag of [...tags.keys()].sort()) {
    const sha = tags.get(tag)!;
    const names = result.get(sha) ?? [];
    names.push(tag);
    result.set(sha, names);
  }
  return result;
}
