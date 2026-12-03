import { gitText } from './git.js';
import type { CommitMetadata, ReadCommitMetadata } from '@repometry/report/internal/json/projections/commit-summary.js';

/**
 * Reads the Git metadata of inspected commits. A commit's metadata does not change, so the reader keeps what it has read,
 * commits Git does not know included: a live report server asks again for every summary.
 */
export function commitMetadataReader(repository: string): ReadCommitMetadata {
  const known = new Map<string, CommitMetadata | undefined>();
  return async revisions => {
    const missing = [...new Set(revisions)].filter(sha => !known.has(sha));
    if (missing.length) {
      const read = await readMetadata(repository, missing);
      for (const sha of missing) known.set(sha, read.get(sha));
    }
    return new Map(revisions.flatMap(sha => {
      const metadata = known.get(sha);
      return metadata === undefined ? [] : [[sha, metadata] as const];
    }));
  };
}

async function readMetadata(repository: string, revisions: readonly string[]): Promise<Map<string, CommitMetadata>> {
  {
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
  }
}

type HistoryCounts = Required<Pick<CommitMetadata, 'commitCount' | 'contributorCount'>>;

/**
 * How many commits each commit reaches, itself included, and how many authors wrote them, by name and email after
 * `.mailmap`. Only the counts leave Git. A shallow clone would undercount, so it gives none.
 */
async function historyCounts(repository: string, commits: readonly string[]): Promise<Map<string, HistoryCounts>> {
  const counts = new Map<string, HistoryCounts>();
  if (!commits.length || (await gitText(repository, ['rev-parse', '--is-shallow-repository'])).trim() !== 'false') return counts;
  // One walk over every commit the inspected ones reach: its parents and its author after .mailmap, as shortlog groups them.
  // In topological order, so a commit's ancestors come after it.
  const fields = (await gitText(repository, ['log', '-z', '--topo-order', '--format=%H %P%x00%aN%x00%aE', ...commits, '--'])).split('\0');
  const index = new Map<string, number>();
  const parents: string[][] = [];
  const authors: number[] = [];
  const authorIds = new Map<string, number>();
  for (let at = 0; at + 2 < fields.length; at += 3) {
    const [sha, ...parentShas] = fields[at]!.trim().split(' ');
    const author = fields[at + 1] + '\0' + fields[at + 2];
    if (!authorIds.has(author)) authorIds.set(author, authorIds.size);
    index.set(sha!, parents.length);
    parents.push(parentShas.filter(Boolean));
    authors.push(authorIds.get(author)!);
  }
  const edges = parents.map(list => list.flatMap(parent => index.has(parent) ? [index.get(parent)!] : []));
  // Inspected commits sit on one line of history, so each one's ancestors are the previous one's plus a few: walking them
  // oldest first, one growing set of seen commits and authors counts everything in one pass. A commit that does not
  // descend from the previous one along first parents starts the set over.
  const seen = new Uint8Array(parents.length);
  const counted = new Uint8Array(authorIds.size);
  let commitCount = 0;
  let contributorCount = 0;
  let previous: number | undefined;
  const ordered = commits.flatMap(sha => index.has(sha) ? [[sha, index.get(sha)!] as const] : []).sort((a, b) => b[1] - a[1]);
  for (const [sha, start] of ordered) {
    if (previous === undefined || !descendsAlongFirstParents(start, previous, edges)) {
      seen.fill(0);
      counted.fill(0);
      commitCount = 0;
      contributorCount = 0;
    }
    const stack = seen[start] ? [] : [start];
    if (!seen[start]) seen[start] = 1;
    for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
      commitCount++;
      if (!counted[authors[node]!]) {
        counted[authors[node]!] = 1;
        contributorCount++;
      }
      for (const parent of edges[node]!) {
        if (seen[parent]) continue;
        seen[parent] = 1;
        stack.push(parent);
      }
    }
    counts.set(sha, { commitCount, contributorCount });
    previous = start;
  }
  return counts;
}

/** Whether `ancestor` is reached from `node` by following first parents. */
function descendsAlongFirstParents(node: number, ancestor: number, edges: readonly (readonly number[])[]): boolean {
  for (let current: number | undefined = node; current !== undefined; current = edges[current]![0]) {
    if (current === ancestor) return true;
    // Topological order puts ancestors at higher positions; past the ancestor's position it cannot be reached.
    if (current > ancestor) return false;
  }
  return false;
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
