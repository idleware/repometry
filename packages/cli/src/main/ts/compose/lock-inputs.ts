import type { LicenseEvidenceFile } from '@repometry/core/internal/model/license-evidence.js';
import type { SourceFile } from '@repometry/core/internal/model/source.js';

const manifestNames = new Set(['Cargo.toml', 'composer.json', 'Gemfile', 'Pipfile', 'pyproject.toml', 'package.json']);
// These lockfiles leave the dev and production split or the workspace names to the package.json files of their project.
const workspaceLocks = new Map([['Cargo.lock', 'Cargo.toml'], ['yarn.lock', 'package.json'], ['pnpm-lock.yaml', 'package.json'],
  ['bun.lock', 'package.json']]);
const exactCompanions = new Map([
  ['package-lock.json', 'package.json'],
  ['npm-shrinkwrap.json', 'package.json'],
  ['composer.lock', 'composer.json'],
  ['Gemfile.lock', 'Gemfile'],
  ['Pipfile.lock', 'Pipfile'],
  ['poetry.lock', 'pyproject.toml'],
  ['pdm.lock', 'pyproject.toml'],
]);

export function isDependencyManifest(path: string): boolean {
  return manifestNames.has(path.slice(path.lastIndexOf('/') + 1));
}

export function selectLockInputs(locks: readonly SourceFile[], manifests: readonly SourceFile[]): LicenseEvidenceFile[] {
  const byPath = new Map([...locks, ...manifests].map(file => [file.path, file]));
  const named = (manifest: string) => manifests.filter(file => file.path.slice(file.path.lastIndexOf('/') + 1) === manifest);
  return locks.flatMap(file => {
    const split = file.path.lastIndexOf('/') + 1;
    const folder = file.path.slice(0, split);
    const name = file.path.slice(split);
    if (name === 'go.sum' && byPath.has(folder + 'go.mod')) return [];
    const exact = name === 'go.mod' ? 'go.sum' : exactCompanions.get(name);
    const companion = exact === undefined ? undefined : byPath.get(folder + exact);
    if (name === 'go.mod' && !companion) return [];
    const workspace = workspaceLocks.get(name);
    const companions = workspace !== undefined ? named(workspace).filter(row => row.path.startsWith(folder)) : companion ? [companion] : [];
    return [companions.length ? { ...file, companions } : file];
  });
}
