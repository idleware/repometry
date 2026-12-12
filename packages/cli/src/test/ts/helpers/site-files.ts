import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import type { Report } from '@repometry/report/internal/json/validation/report.js';
import { exportSite } from '@repometry/report/internal/html/site/export-site.js';
import type { SiteOptions } from '@repometry/report/internal/html/site/export-site.js';

export async function siteFiles(reports: readonly Report[], options: SiteOptions = {}): Promise<Map<string, Buffer>> {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-site-files-'));
  try {
    await exportSite({ list: async () => reports, async read(subject) {
      const report = reports.find(candidate => candidate.subject.id === subject.id && candidate.subject.kind === subject.kind);
      if (!report) throw new Error('Missing fixture inspection ' + subject.id);
      return report;
    } }, directory, options);
    const files = await readdir(directory, { recursive: true, withFileTypes: true });
    const entries = files.filter(file => file.isFile() && file.name !== 'export-files.json');
    return new Map(await Promise.all(entries.map(async file => {
      const path = join(file.parentPath, file.name);
      return [relative(directory, path).split(sep).join('/'), await readFile(path)] as const;
    })));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
