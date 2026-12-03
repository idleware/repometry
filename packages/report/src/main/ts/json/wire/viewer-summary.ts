import { packJson, unpackJson } from './compact-json.js';
import { summarySchema } from './summary-model.js';
import type { RepositorySummary } from './summary-model.js';

export const viewerSummarySchema = 'urn:repometry:schema:viewer-summary:2';

export function encodeViewerSummary({ commits, ...header }: RepositorySummary) {
  const authors: { name: string }[] = [];
  const indexes = new Map<string, number>();
  const rows = commits.map(({ author, ...row }) => {
    if (author === undefined) return row;
    const { name } = author;
    let position = indexes.get(name);
    if (position === undefined) {
      position = authors.length;
      authors.push({ name });
      indexes.set(name, position);
    }
    return { ...row, author: position };
  });
  return packJson({ ...header, schema: viewerSummarySchema, authors, commits: rows });
}

export function decodeViewerSummary(value: unknown): unknown {
  try {
    const data = unpackJson(value);
    if (!record(data)) return data;
    if (data.schema !== viewerSummarySchema) return plainSummary(data);
    const { authors, commits, ...header } = data;
    if (!Array.isArray(authors) || !Array.isArray(commits) || !authors.every(author =>
      record(author) && typeof author.name === 'string')) {
      return undefined;
    }
    const names = authors.map(({ name }) => ({ name }));
    const rows = commits.map(row => decodeAuthor(row, names));
    return rows.includes(undefined) ? undefined : { ...header, schema: summarySchema, commits: rows };
  } catch {
    return undefined;
  }
}

function plainSummary(data: Record<string, unknown>): unknown {
  if (data.schema !== summarySchema || !Array.isArray(data.commits)) return data;
  let commits: unknown[] | undefined;
  for (const [index, row] of data.commits.entries()) {
    if (!record(row) || !record(row.author) || typeof row.author.name !== 'string' || !Object.hasOwn(row.author, 'email')) continue;
    commits ??= data.commits.slice();
    commits[index] = { ...row, author: { name: row.author.name } };
  }
  return commits === undefined ? data : { ...data, commits };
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
