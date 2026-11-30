import { join } from 'node:path';
import type { LockPackage } from '@repometry/lockparse';
import { conventionalLicense, packageEntries, packageSegment, readPackageFile } from './package-store-fs.js';
import type { PackageLicenseEvidence } from './package-store-evidence.js';

export async function swiftPackageReader(project: string | undefined) {
  if (project === undefined) return undefined;
  const checkouts = join(project, '.build', 'checkouts');
  const directories = await packageEntries(checkouts, 'directory');
  if (directories === undefined) return undefined;
  const byName = new Map<string, string | null>();
  for (const directory of directories) {
    const name = directory.toLowerCase();
    byName.set(name, byName.has(name) ? null : directory);
  }
  return async (row: LockPackage): Promise<PackageLicenseEvidence | undefined> => {
    if (row.source !== 'git' || row.sourceRevision === undefined || !packageSegment(row.name)) return undefined;
    const name = row.name.toLowerCase();
    const revision = row.sourceRevision.toLowerCase();
    const directory = byName.get(name);
    if (!directory) return undefined;
    const checkout = join(checkouts, directory);
    const head = await readPackageFile(join(checkout, '.git', 'HEAD'), 80);
    if (head?.toString('ascii').trim().toLowerCase() !== revision) return undefined;
    const license = await conventionalLicense(checkout);
    return license === undefined ? undefined : { licenseSource: 'package-store-fingerprint', license };
  };
}
