import { diffBlobHunks, diffMethod, hasGitLineCoordinates, lineRanges, oid, rawChanges, regularFile, stableDiff } from './changes.js';
import { GitBlobReader, gitUtf8 } from './git.js';
import type { FileLineChange, LineChanges, LineRange } from '@repometry/core/internal/model/changes.js';

/**
 * The changed lines of every regular file between two commits, on both sides, following renames. A binary file, or one
 * whose line breaks Git and parsers may count differently, changes as a whole.
 */
export async function readLineChanges(repository: string, base: string, head: string): Promise<LineChanges> {
  if (!oid.test(base) || !oid.test(head)) throw new Error('Git diff requires full commit IDs');
  if (base === head) return { files: [] };
  const raw = await gitUtf8(repository, ['diff', ...stableDiff, '--raw', '-z', '--no-abbrev',
    `--find-renames=${diffMethod.renameThresholdPercent}%`, `-l${diffMethod.renameLimit}`, base, head, '--']);
  const blobs = new GitBlobReader(repository);
  const files: FileLineChange[] = [];
  const changes = rawChanges(raw);
  const parallelFiles = 4;
  try {
    for (let offset = 0; offset < changes.length; offset += parallelFiles) {
      const batch = changes.slice(offset, offset + parallelFiles);
      // Drain the batch before closing the shared reader, even if a diff fails.
      const results = await Promise.allSettled(batch.map(change => fileChange(repository, blobs, change)));
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason;
        if (result.value) files.push(result.value);
      }
    }
  } finally {
    blobs.close();
  }
  return { files };
}

async function fileChange(repository: string, blobs: GitBlobReader, change: ReturnType<typeof rawChanges>[number])
  : Promise<FileLineChange | undefined> {
  const path = regularFile.test(change.mode) ? change.path : null;
  const { previous } = change;
  if (path === null && previous === undefined) return undefined;
  const text = (subject: { path: string; oid: string } | undefined) => subject === undefined
    ? Promise.resolve('') : blobs.read([subject.oid]).then(([bytes]) => lineText(subject.path, bytes));
  const [headText, baseText] = await Promise.all([text(path === null ? undefined : { path, oid: change.oid }), text(previous)]);
  const file = { path, previous: previous?.path ?? null };
  if (headText === undefined || baseText === undefined) return { ...file, added: [], removed: [], whole: true, hunks: [] };
  if (path === null || previous === undefined) {
    return { ...file, added: wholeRange(headText), removed: wholeRange(baseText), whole: false, hunks: [] };
  }
  const hunks = await diffBlobHunks(repository, previous.oid, change.oid);
  return { ...file, added: lineRanges(hunks.map(hunk => hunk.head)), removed: lineRanges(hunks.map(hunk => hunk.base)), whole: false, hunks };
}

/** Text whose lines Git numbers the same way parsers do, or undefined. */
function lineText(path: string, bytes: Buffer | undefined): string | undefined {
  if (bytes === undefined) return undefined;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
  return hasGitLineCoordinates(path, text) ? text : undefined;
}

function wholeRange(text: string): readonly LineRange[] {
  const count = text.split('\n').length - Number(text.endsWith('\n'));
  return text === '' ? [] : [{ first: 1, last: count }];
}
