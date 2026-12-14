import { realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Dependency } from '@repometry/core/internal/inspection-plugin.js';
import type { LockPackage } from '@repometry/lockparse';
import { cargoPackageReader } from './cargo-package-license.js';
import { gemPackageReader } from './gem-package-license.js';
import { goModuleLicenses } from './go-module-license.js';
import { hexPackageReader } from './hex-package-license.js';
import { mavenPackageReader } from './maven-package-license.js';
import { nugetPackageReader } from './nuget-package-license.js';
import { pubPackageReader } from './pub-package-license.js';
import { pythonPackageReader } from './python-package-license.js';
import { swiftPackageReader } from './swift-package-license.js';
import type { PackageLicenseEvidence } from './package-store-evidence.js';

const hints = new Map([
  ['go', 'go mod download'], ['cargo', 'cargo fetch'], ['poetry', 'poetry install'], ['pipenv', 'pipenv sync'],
  ['uv', 'uv sync'], ['pdm', 'pdm sync'], ['gradle', 'gradle dependencies'], ['nuget', 'dotnet restore'],
  ['bundler', 'bundle install'], ['dart', 'dart pub get'], ['mix', 'mix deps.get'], ['swift', 'swift package resolve'],
]);

export function packageStoreHint(format: string): string | undefined {
  return hints.get(format);
}

export function missingPackageLicense({ license, licenseSource }: Pick<Dependency, 'license' | 'licenseSource'>): boolean {
  return license === undefined && licenseSource === undefined;
}

type PackageReader = (row: LockPackage) => Promise<PackageLicenseEvidence | undefined>;

async function localProject(path: string, root: string | undefined): Promise<string | undefined> {
  const canonical = root === undefined ? undefined : await realpath(root).catch(() => undefined);
  return canonical === undefined ? undefined : join(canonical, dirname(path));
}

const globalReaders = new Map([
  ['cargo', cargoPackageReader], ['nuget', nugetPackageReader], ['gradle', mavenPackageReader], ['dart', pubPackageReader],
]);
const localReaders = new Map([
  ['bundler', gemPackageReader], ['mix', hexPackageReader], ['swift', swiftPackageReader],
  ['poetry', pythonPackageReader], ['pipenv', pythonPackageReader], ['uv', pythonPackageReader], ['pdm', pythonPackageReader],
]);

async function packageReader(format: string, path: string, root: string | undefined): Promise<PackageReader | undefined> {
  const global = globalReaders.get(format);
  if (global !== undefined) return global();
  const local = localReaders.get(format);
  return local === undefined ? undefined : local(await localProject(path, root));
}

export async function packageStoreLicenses(format: string, path: string, root: string | undefined,
  packages: readonly LockPackage[]): Promise<readonly (LockPackage & Pick<Dependency, 'licenseSource'>)[]> {
  if (!hints.has(format) || !packages.some(missingPackageLicense)) return packages;
  if (format === 'go') return goModuleLicenses(packages);
  const read = await packageReader(format, path, root);
  if (read === undefined) return packages;
  const result: (LockPackage & Pick<Dependency, 'licenseSource'>)[] = [];
  for (const row of packages) {
    const evidence = row.license === undefined ? await read(row) : undefined;
    result.push(evidence === undefined ? row : { ...row, ...evidence });
  }
  return result;
}
