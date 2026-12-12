import { licenseFiles, type InspectionInputs, type RegistryLicense } from '@repometry/core/internal/inspection-plugin.js';
import { maxLicenseLength } from './dependencies.js';
import type { Dependency, DependencySource, RawDependencySource } from './dependencies.js';
import { readLockfile } from './lock-inventory.js';
import { licenseKind } from './policy.js';
import { readSbom } from './sbom.js';

/** Reads every lockfile and SBOM into dependency sources; an unreadable file becomes a diagnostic. */
export async function readInventory(context: InspectionInputs, registry: readonly RegistryLicense[] = []): Promise<DependencySource[]> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const inventory: DependencySource[] = [];
  for (const input of context.read('licenseFiles', licenseFiles)) {
    const { path, bytes, format, normalized } = input;
    if (normalized !== undefined) {
      inventory.push(normalized);
      continue;
    }
    try {
      const text = decoder.decode(bytes);
      const found = new Map(registry.filter(row => row.path === path).map(row => [row.id, row.license]));
      const sources = format === undefined ? await readLockfile(input, text, found) : [{ path, format, packages: readSbom(format, text) }];
      for (const source of sources) inventory.push(inventorySource(source));
    } catch (error) {
      context.emitDiagnostic?.('Unable to read ' + (format ?? 'lockfile') + ' license metadata: ' + (error instanceof Error ? error.message : String(error)), path);
    }
  }
  return inventory;
}

function inventorySource(source: RawDependencySource): DependencySource {
  const kinds = { osi: 0, other: 0, unknown: 0 };
  const groups = new Map<string, number>();
  const packages = source.packages.map(boundLicense);
  for (const item of packages) {
    kinds[licenseKind(item.license)]++;
    for (const group of item.groups) groups.set(group, (groups.get(group) ?? 0) + 1);
  }
  return { ...source, packages, groups: [...groups].map(([name, count]) => ({ name, count })), licenseKinds: kinds };
}

function boundLicense(dependency: Dependency): Dependency {
  if ((dependency.license?.length ?? 0) <= maxLicenseLength) return dependency;
  const { license: _, ...rest } = dependency;
  return { ...rest, overlongLicense: true };
}
