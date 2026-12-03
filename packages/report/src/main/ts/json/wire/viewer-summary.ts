import { packJson, unpackJson } from './compact-json.js';
import { summarySchema } from './summary-model.js';
import type { CommitSummary, RepositorySummary } from './summary-model.js';

export const viewerSummarySchema = 'urn:repometry:schema:viewer-summary:2';

export function encodeViewerSummary({ commits, ...header }: RepositorySummary) {
  const authors: NonNullable<CommitSummary['author']>[] = [];
  const indexes = new Map<string, number>();
  const rows = commits.map(({ author, ...row }) => {
    if (author === undefined) return row;
    const key = JSON.stringify(author);
    let position = indexes.get(key);
    if (position === undefined) {
      position = authors.length;
      authors.push(author);
      indexes.set(key, position);
    }
    return { ...row, author: position };
  });
  return packJson({ ...header, schema: viewerSummarySchema, authors, commits: rows });
}

export function decodeViewerSummary(value: unknown): unknown {
  try {
    const data = unpackJson(value);
    if (!record(data) || data.schema !== viewerSummarySchema) return data;
    const { authors, commits, ...header } = data;
    if (!Array.isArray(authors) || !Array.isArray(commits) || !authors.every(author =>
      record(author) && typeof author.name === 'string' && (author.email === undefined || typeof author.email === 'string'))) {
      return undefined;
    }
    const rows = commits.map(row => decodeAuthor(row, authors));
    return rows.includes(undefined) ? undefined : { ...header, schema: summarySchema, commits: rows };
  } catch {
    return undefined;
  }
}

function decodeAuthor(row: unknown, authors: readonly unknown[]): unknown {
  if (!record(row)) return undefined;
  if (row.author === undefined) return row;
  if (typeof row.author !== 'number' || !Number.isSafeInteger(row.author) || row.author < 0 || row.author >= authors.length) return undefined;
  return { ...row, author: authors[row.author] };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
