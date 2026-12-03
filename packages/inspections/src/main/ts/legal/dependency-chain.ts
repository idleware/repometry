import type { DependencySource } from './dependencies.js';

const maxDisplayedPackages = 12;

export function dependencyChains({ packages, lockfile }: DependencySource): (id: string | undefined) => string | undefined {
  if (!lockfile?.roots.length || !lockfile.edges.length) return () => undefined;
  const names = new Map(packages.map(row => [row.id, row.name + (row.version === undefined ? '' : '@' + row.version)]));
  const children = new Map<string, string[]>();
  for (const { from, to } of lockfile.edges) {
    const targets = children.get(from);
    if (targets === undefined) children.set(from, [to]);
    else targets.push(to);
  }
  const next = [...lockfile.roots];
  const parents = new Map<string, string | undefined>(next.map(id => [id, undefined]));
  for (let index = 0; index < next.length; index++) {
    const parent = next[index]!;
    for (const child of children.get(parent) ?? []) {
      if (!parents.has(child)) {
        parents.set(child, parent);
        next.push(child);
      }
    }
  }
  return id => {
    const chain: string[] = [];
    for (let item = id; item !== undefined; item = parents.get(item)) {
      const label = names.get(item);
      if (label === undefined) break;
      if (chain.length === maxDisplayedPackages) return '… → ' + chain.reverse().join(' → ');
      chain.push(label);
    }
    return chain.length > 1 ? chain.reverse().join(' → ') : undefined;
  };
}
