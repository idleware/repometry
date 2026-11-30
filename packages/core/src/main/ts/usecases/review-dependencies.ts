import type { Dependency, DependencySource } from '../model/dependency-inventory.js';
import type { ReviewDigest } from '../model/pull-review.js';

function groupPackages<Key extends 'name' | 'version'>(packages: readonly Dependency[], key: Key): Map<Dependency[Key], Dependency[]> {
  const result = new Map<Dependency[Key], Dependency[]>();
  for (const dependency of packages) {
    const group = result.get(dependency[key]);
    if (group) group.push(dependency);
    else result.set(dependency[key], [dependency]);
  }
  return result;
}

export function changedDependencyLicenses(base: DependencySource, head: DependencySource) {
  const previous = groupPackages(base.packages, 'name');
  const current = groupPackages(head.packages, 'name');
  const result: { dependency: Dependency; before: string; after: string }[] = [];
  for (const [name, packages] of current) {
    const earlier = previous.get(name);
    if (!earlier) continue;
    for (const [before, dependency] of pairPackages(earlier, packages)) {
      if (before.license === undefined || dependency.license === undefined || normalize(before.license) === normalize(dependency.license)) continue;
      result.push({ dependency, before: before.license, after: dependency.license });
    }
  }
  return result;
}

function pairPackages(before: readonly Dependency[], after: readonly Dependency[]): readonly (readonly [Dependency, Dependency])[] {
  if (before.length === 1 && after.length === 1) return [[before[0]!, after[0]!]];
  // Several copies of one dependency need an unambiguous match by version.
  const previous = groupPackages(before, 'version');
  const current = groupPackages(after, 'version');
  return [...current].flatMap(([version, packages]) => {
    const earlier = previous.get(version);
    return version !== undefined && earlier?.length === 1 && packages.length === 1 ? [[earlier[0]!, packages[0]!] as const] : [];
  });
}

function normalize(declaration: string): string {
  return declaration.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function compareDependencySources(before: readonly DependencySource[], after: readonly DependencySource[],
  renamed: ReadonlyMap<string, string>): NonNullable<ReviewDigest['dependencies']> {
  const previous = new Map(before.map(source => [source.path, source]));
  const totals = { added: 0, removed: 0, updated: 0 };
  for (const head of after) {
    const path = renamed.get(head.path) ?? head.path;
    const base = previous.get(path);
    previous.delete(path);
    comparePackages(base?.packages ?? [], head.packages, totals);
  }
  for (const { packages } of previous.values()) totals.removed += packages.length;
  return totals;
}

function comparePackages(before: readonly Dependency[], after: readonly Dependency[], totals: { added: number; removed: number; updated: number }): void {
  const previous = groupPackages(before, 'name');
  for (const [name, current] of groupPackages(after, 'name')) {
    const earlier = previous.get(name) ?? [];
    previous.delete(name);
    const copies = new Map([...groupPackages(earlier, 'version')].map(([version, rows]) => [version, rows.length]));
    let unchanged = 0;
    for (const { version } of current) {
      const count = copies.get(version) ?? 0;
      if (count === 0) continue;
      unchanged++;
      copies.set(version, count - 1);
    }
    const updated = Math.min(earlier.length, current.length) - unchanged;
    totals.updated += updated;
    totals.added += current.length - unchanged - updated;
    totals.removed += earlier.length - unchanged - updated;
  }
  for (const packages of previous.values()) totals.removed += packages.length;
}
