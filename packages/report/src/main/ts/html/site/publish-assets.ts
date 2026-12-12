import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exportManifest, exportManifestName, type readExportDestination } from './export-destination.js';

type PreviousExport = Awaited<ReturnType<typeof readExportDestination>>;

export async function publishAssets(destination: string, staging: string, previous: PreviousExport,
  staged: ReadonlySet<string>, requiredDirectories: ReadonlySet<string>): Promise<readonly string[]> {
  const retired = [...previous.files].filter(name => !name.includes('/') && name !== exportManifestName && !staged.has(name));
  // Keep content-addressed data available to tabs that opened an earlier summary.
  const retained = [...previous.files].filter(name => name.includes('/'));
  const current = [...retained, ...staged];
  const install = (name: string) => rename(join(staging, name), join(destination, name));
  await writeFile(join(staging, exportManifestName), exportManifest(current), { mode: 0o644 });
  if (previous.files.size && (retired.length || current.some(name => !previous.files.has(name)))) {
    // A retry can recognise both sets of assets after an interrupted replacement.
    const interim = join(staging, 'interim-export-files.json');
    await writeFile(interim, exportManifest([...previous.files, ...current]), { mode: 0o644 });
    await rename(interim, join(destination, exportManifestName));
  }
  const afterDependencies = ['viewer.js', 'summary.json', 'index.html'];
  for (const directory of requiredDirectories) {
    if (!previous.directories.has(directory)) await mkdir(join(destination, directory));
  }
  const dataAssets = [...staged].filter(name => !afterDependencies.includes(name));
  for (let start = 0; start < dataAssets.length; start += 24) {
    const results = await Promise.allSettled(dataAssets.slice(start, start + 24).map(install));
    const failed = results.find(result => result.status === 'rejected');
    if (failed !== undefined) throw failed.reason;
  }
  for (const name of afterDependencies) await install(name);
  for (const name of retired) await rm(join(destination, name), { force: true });
  await install(exportManifestName);
  return current;
}
