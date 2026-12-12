import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import { digest } from '@repometry/core/internal/model/snapshot.js';
import type { Subject } from '@repometry/core/internal/model/snapshot.js';
import { readStoredReport, type ExportReportReader } from '../validation/report.js';
import { ObjectCache } from './report-tree.js';
import type { LocalObjectStore } from './object-store.js';

export function localExportReader(directory: string, textOf: (subject: Subject) => Promise<string>,
  objectStore: LocalObjectStore): ExportReportReader {
  const cache = new ObjectCache(16 * 1024 * 1024, true);
  const objects = objectStore.source(cache);
  const verified = new Set<string>();
  const verifiedMeasurements = new WeakMap<readonly unknown[], string>();
  const open: ExportReportReader['open'] = async subject => {
    const text = await textOf(subject);
    return {
      contents: digest(text),
      read: async () => {
        let revision = '';
        let contentAddressed = true;
        const ids = new Set<string>();
        const report = await readStoredReport(text, subject, {
          rowsWithPath: objects.rowsWithPath,
          async read(wanted, verify) {
            const values = await objects.read(wanted, verify);
            if (!verify) contentAddressed = false;
            for (const id of wanted) ids.add(id);
            return values;
          },
        }, value => { revision = value; }, verifiedMeasurements);
        if (contentAddressed) for (const id of ids) verified.add(id);
        return { report, revision, ...(contentAddressed ? { objects: [...ids] } : {}) };
      },
    };
  };
  return {
    directory,
    releaseDecodedObjects: () => cache.clear(),
    ordered: subjects => exportOrder(directory, subjects),
    open,
    read: async subject => {
      const input = await open(subject);
      return { ...await input.read(), contents: input.contents };
    },
    verifyObjects: async ids => {
      // Several inspections share the same immutable objects. Verify their bytes once in this export.
      const pending = ids.filter(id => !verified.has(id));
      await objectStore.verify(pending);
      for (const id of pending) verified.add(id);
    },
    matches: async (subject, contents) => digest(await textOf(subject)) === contents,
  };
}

async function exportOrder(directory: string, subjects: readonly Subject[]): Promise<readonly Subject[]> {
  // The digest is only a locality hint. Every report is still verified and supplies the exported summary.
  let summary: unknown;
  try {
    const path = join(directory, 'summary.json');
    const file = await lstat(path);
    if (!file.isFile() || file.size > 32 * 1024 * 1024) return subjects;
    summary = JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return subjects;
  }
  if (!isRecord(summary) || !Array.isArray(summary.commits)) return subjects;
  const ranks = new Map<string, number>();
  summary.commits.forEach((row: unknown, index: number) => {
    if (isRecord(row) && typeof row.sha === 'string') ranks.set(row.sha, index);
  });
  return [...subjects].sort((a, b) => (ranks.get(a.id) ?? ranks.size) - (ranks.get(b.id) ?? ranks.size));
}
