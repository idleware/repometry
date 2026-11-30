import { homedir } from 'node:os';
import { join } from 'node:path';
import type { LockPackage } from '@repometry/lockparse';
import { conventionalLicense, packageSegment, packageStoreRoot, readPackageFile } from './package-store-fs.js';
import type { PackageLicenseEvidence } from './package-store-evidence.js';

export async function pubPackageReader() {
  const home = homedir();
  const systemCache = process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Pub', 'Cache') : join(home, '.pub-cache');
  const cache = await packageStoreRoot(process.env.PUB_CACHE || systemCache);
  if (cache === undefined) return undefined;
  return async (row: LockPackage): Promise<PackageLicenseEvidence | undefined> => {
    if (row.source !== 'registry' || !row.publicRegistry || row.version === undefined
      || !packageSegment(row.name) || !packageSegment(row.version)) return undefined;
    const directory = row.name + '-' + row.version;
    if (row.integrity !== undefined) {
      const hash = await readPackageFile(join(cache, 'hosted-hashes', 'pub.dev', directory + '.sha256'), 80);
      if (hash === undefined || 'sha256:' + hash.toString('ascii').trim().toLowerCase() !== row.integrity.toLowerCase()) return undefined;
    }
    const license = await conventionalLicense(join(cache, 'hosted', 'pub.dev', directory));
    return license === undefined ? undefined : { licenseSource: 'package-store-fingerprint', license };
  };
}
