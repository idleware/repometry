import { homedir } from 'node:os';
import { join } from 'node:path';
import { tomlLicense, tomlLicenseFile } from '@repometry/core/internal/model/toml-license.js';
import type { LockPackage } from '@repometry/lockparse';
import { conventionalLicense, matchesPackageArchive, packageEntries, packageLicenseText, packageRelativePath,
  packageSegment, packageStoreRoot, packageText } from './package-store-fs.js';
import type { PackageLicenseEvidence } from './package-store-evidence.js';

export async function cargoPackageReader() {
  const home = await packageStoreRoot(process.env.CARGO_HOME || join(homedir(), '.cargo'));
  const registries = home === undefined ? undefined : await packageEntries(join(home, 'registry', 'src'), 'directory');
  if (home === undefined || registries === undefined) return undefined;
  return async (row: LockPackage): Promise<PackageLicenseEvidence | undefined> => {
    if (row.source !== 'registry' || row.version === undefined || !packageSegment(row.name) || !packageSegment(row.version)) return undefined;
    const key = row.name + '-' + row.version;
    let result: PackageLicenseEvidence | undefined;
    for (const registry of registries) {
      const source = join(home, 'registry', 'src', registry, key);
      const manifest = await packageText(join(source, 'Cargo.toml'));
      if (manifest === undefined) continue;
      if (row.integrity !== undefined) {
        if (!await matchesPackageArchive(join(home, 'registry', 'cache', registry, key + '.crate'), row.integrity)) continue;
      } else if (row.id.includes('?') || !/^(?:index|github)\.crates\.io-[a-f0-9]+$/.test(registry)) continue;
      const evidence = await cargoLicense(source, manifest);
      if (result !== undefined && (result.license !== evidence.license || result.licenseSource !== evidence.licenseSource)) return undefined;
      result = evidence;
    }
    return result;
  };
}

async function cargoLicense(source: string, manifest: string): Promise<PackageLicenseEvidence> {
  const declared = tomlLicense(manifest, ['package']);
  if (declared !== undefined) return { licenseSource: 'package-store-declaration', license: declared };
  const file = tomlLicenseFile(manifest, ['package']);
  const path = file === undefined ? undefined : packageRelativePath(source, file);
  const license = file === undefined ? await conventionalLicense(source) : path === undefined ? undefined : await packageLicenseText(path);
  return { licenseSource: 'package-store-fingerprint', ...(license === undefined ? {} : { license }) };
}
