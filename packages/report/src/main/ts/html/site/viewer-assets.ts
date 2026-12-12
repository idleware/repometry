import { readFile } from 'node:fs/promises';

export const appDirectory = new URL('../app/', import.meta.url);
export const resourceDirectory = new URL('../../../resources/viewer/', import.meta.url);

/** The node-side build keeps maps for coverage. Published browser assets keep their original bytes. */
export async function readBrowserScript(source: URL): Promise<string> {
  const script = await readFile(source, 'utf8');
  return script.replace(/(^|\n)\/\/# sourceMappingURL=[^\r\n]*(?:\r?\n)?$/, '$1');
}
