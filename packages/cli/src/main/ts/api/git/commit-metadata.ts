import { gitText, readGitLog } from './git.js';
import type { CommitMetadata, ReadCommitMetadata } from '@repometry/report/internal/projections.js';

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
  const result = new Map<string, CommitMetadata>();
  await readGitLog(repository, ['--ignore-missing', '--no-walk=unsorted', '--no-show-signature',
    '--format=%H%x00%cI%x00%an%x00%ae%x00%B'], revisions, 5, fields => {
    const [sha, date, name, email, message] = fields as readonly [string, string, string, string, string];
    const time = Date.parse(date);
    result.set(sha, { ...(Number.isFinite(time) ? { committedAt: new Date(time).toISOString() } : {}),
      subject: message.split(/\r?\n/, 1)[0]!, author: { name, email } });
  });
  const requested = new Set(revisions);
  for (const [sha, tags] of await tagsByCommit(repository)) {
    if (requested.has(sha)) result.set(sha, { ...result.get(sha), tags });
  }
  for (const [sha, counts] of await historyCounts(repository, [...result.keys()])) {
    result.set(sha, { ...result.get(sha), ...counts });
  }
  return result;
}

type HistoryCounts = { -readonly [Key in 'commitCount' | 'contributorCount']-?: NonNullable<CommitMetadata[Key]> };

/**
 * How many commits each commit reaches, itself included, and how many authors wrote them, by name and email after
 * `.mailmap`. Only the counts leave Git. A shallow clone would undercount, so it gives none.
 */
async function historyCounts(repository: string, commits: readonly string[]): Promise<Map<string, HistoryCounts>> {
  const counts = new Map<string, HistoryCounts>();
  if (!commits.length || (await gitText(repository, ['rev-parse', '--is-shallow-repository'])).trim() !== 'false') return counts;
  // One walk over every commit the inspected ones reach: its parents and its author after .mailmap, as shortlog groups them.
  // In topological order, so a commit's ancestors come after it.
  const index = new Map<string, number>();
  const parents: string[][] = [];
  const authors: number[] = [];
  const authorIds = new Map<string, number>();
  await readGitLog(repository, ['--topo-order', '--format=%H %P%x00%aN%x00%aE'], commits, 3, ([header, name, email]) => {
    const [sha, ...parentShas] = header!.trim().split(' ');
    const author = name + '\0' + email;
    if (!authorIds.has(author)) authorIds.set(author, authorIds.size);
    index.set(sha!, parents.length);
    parents.push(parentShas.filter(Boolean));
    authors.push(authorIds.get(author)!);
  });
  const edges = parents.map(list => list.flatMap(parent => index.has(parent) ? [index.get(parent)!] : []));
  // Inspected commits sit on one line of history, so each one's ancestors are the previous one's plus a few: walking them
  // oldest first, one growing set of seen commits and authors counts everything in one pass. A commit that does not
  // descend from the previous one along first parents starts the set over.
  const seen = new Uint8Array(parents.length);
  const counted = new Uint8Array(authorIds.size);
  const totals = { commitCount: 0, contributorCount: 0 };
  const graph = { edges, authors };
  let previous: number | undefined;
  const ordered = commits.flatMap(sha => index.has(sha) ? [[sha, index.get(sha)!] as const] : []).sort((a, b) => b[1] - a[1]);
  for (const [sha, start] of ordered) {
    if (previous === undefined || !descendsAlongFirstParents(start, previous, edges)) {
      seen.fill(0);
      counted.fill(0);
      totals.commitCount = 0;
      totals.contributorCount = 0;
    }
    countAncestors(start, graph, seen, counted, totals);
    counts.set(sha, { commitCount: totals.commitCount, contributorCount: totals.contributorCount });
    previous = start;
  }
  return counts;
}

function countAncestors(start: number, { edges, authors }: { edges: readonly (readonly number[])[]; authors: readonly number[] },
  seen: Uint8Array, counted: Uint8Array, totals: HistoryCounts): void {
  if (seen[start]) return;
  const stack = [start];
  seen[start] = 1;
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    totals.commitCount++;
    const author = authors[node]!;
    if (!counted[author]) {
      counted[author] = 1;
      totals.contributorCount++;
    }
    for (const parent of edges[node]!) {
      if (seen[parent]) continue;
      seen[parent] = 1;
      stack.push(parent);
    }
  }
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
