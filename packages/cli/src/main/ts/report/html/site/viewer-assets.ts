import { readFile } from 'node:fs/promises';

export const appDirectory = new URL('.', import.meta.resolve('@repometry/report/internal/html/app/viewer.js'));
export const resourceDirectory = new URL('.', import.meta.resolve('@repometry/report/internal/assets/index.html'));

/** The node-side build keeps maps for coverage. Published browser assets keep their original bytes. */
export async function readBrowserScript(source: URL): Promise<string> {
  const script = await readFile(source, 'utf8');
  return script.replace(/(^|\n)\/\/# sourceMappingURL=[^\r\n]*(?:\r?\n)?$/, '$1');
}
