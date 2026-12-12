import { dependencyPackageUrl, packageUrl, versionedPackageUrl } from '@repometry/core/internal/dependencies.js';
import type { Dependency, DependencySource } from '@repometry/core/internal/dependencies.js';

/** A dependency to check, with the package URL that advisories name and the versioned one that queries use. */
export interface Target {
  readonly source: number;
  readonly path: string;
  readonly dependency: Dependency & { readonly id: string; readonly version: string };
  readonly packageUrl: string;
  readonly purl: string;
  readonly go: boolean;
}

function hasPublicOrigin(source: DependencySource, row: Dependency, origins: ReadonlyMap<string, ReadonlySet<string>>): boolean {
  if (source.format || source.lockfile === undefined || row.source !== 'registry' || row.id === undefined) return false;
  // npm's own lockfile reader only calls the default public registry a registry. Yarn, pnpm and Bun readers call any
  // registry a registry, so their packages need the lockfile's proof like every other format.
  if (source.lockfile.ecosystem === 'npm' && /^npm(?:-|$)/.test(source.lockfile.format)) return true;
  // Cargo's reader adds a source qualifier to IDs from every non-default origin.
  if (source.lockfile.ecosystem === 'cargo') return row.id.startsWith('pkg:cargo/') && !row.id.includes('?');
  return origins.get(source.path)?.has(row.id) === true;
}

export function targets(sources: readonly DependencySource[], origins: ReadonlyMap<string, ReadonlySet<string>>, include: (path: string) => boolean,
  groups: readonly string[] | undefined) {
  const selected = groups === undefined ? undefined : new Set(groups);
  let outsideGroups = 0;
  const eligible = sources.flatMap((source, index): Target[] => {
    if (!include(source.path)) return [];
    return source.packages.flatMap(row => {
      if (selected !== undefined && row.groups.length > 0 && !row.groups.some(label => selected.has(label))) {
        outsideGroups++;
        return [];
      }
      if (row.id === undefined || row.version === undefined) return [];
      // A Go module path does not show whether the module is private, so Go modules are matched on this machine.
      const go = !source.format && source.lockfile?.ecosystem === 'go' && row.source !== 'path';
      if (!go && !hasPublicOrigin(source, row, origins)) return [];
      const base = go ? packageUrl('golang', row.name) : dependencyPackageUrl(source, row);
      const purl = base === undefined ? undefined : versionedPackageUrl(base, row.version);
      return purl === undefined || base === undefined ? [] : [{ source: index, path: source.path,
        dependency: { ...row, id: row.id, version: row.version }, packageUrl: base, purl, go }];
    });
  });
  return { eligible, outsideGroups };
}
