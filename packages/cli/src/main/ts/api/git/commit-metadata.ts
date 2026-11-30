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
    for (const [sha, counts] of await historyCounts(repository, [...result.keys()])) {
      result.set(sha, { ...result.get(sha), ...counts });
    }
    return result;
  };
}

type HistoryCounts = Required<Pick<CommitMetadata, 'commitCount' | 'contributorCount'>>;

/**
 * How many commits each commit reaches, itself included, and how many authors wrote them, by name and email after
 * `.mailmap`. Only the counts leave Git. A shallow clone would undercount, so it gives none.
 */
async function historyCounts(repository: string, commits: readonly string[]): Promise<Map<string, HistoryCounts>> {
  const counts = new Map<string, HistoryCounts>();
  if ((await gitText(repository, ['rev-parse', '--is-shallow-repository'])).trim() !== 'false') return counts;
  const queue = [...commits];
  await Promise.all(Array.from({ length: Math.min(8, queue.length) }, async () => {
    for (let sha = queue.pop(); sha !== undefined; sha = queue.pop()) {
      // One line per author: the author's commits, a tab, the name and email.
      const authors = (await gitText(repository, ['shortlog', '-s', '-e', sha, '--'])).split('\n').filter(line => line.trim());
      const commitCount = authors.reduce((sum, line) => sum + Number.parseInt(line, 10), 0);
      if (Number.isSafeInteger(commitCount) && commitCount > 0) counts.set(sha, { commitCount, contributorCount: authors.length });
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
