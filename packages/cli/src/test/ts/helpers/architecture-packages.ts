import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Every package's sources under the module path they had in one tree, so the layer rules below read the same. The rank is
 * the package direction: a package imports only packages of a lower rank, by name, and declares each in its dependencies.
 */
export const { workspaces } = JSON.parse(readFileSync('../../package.json', 'utf8')) as { workspaces: string[] };
const languageProviders = languagePackages();
const treeSitterEngine = '@repometry/tree-sitter';
const languageProviderNames = languageProviders.map(({ name }) => name);
const engineOwners = new Map<string, readonly string[]>([
  [treeSitterEngine, languageProviderNames],
  ['web-tree-sitter', [treeSitterEngine, ...languageProviderNames]],
]);
export const dependencyFields = ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies'] as const;
export type DependencyField = (typeof dependencyFields)[number];

export const inspectionPackagePrefix = 'inspections-package/';
export const reportPackagePrefix = 'report-package/';

export const packages = [
  { name: '@repometry/core', dir: '../core', prefix: 'core/', rank: 0 },
  { name: '@repometry/lockparse', dir: '../lockparse', prefix: 'lockparse/', rank: 0 },
  { name: '@repometry/tool-process', dir: '../tool-process', prefix: 'tool-process/', rank: 0 },
  { name: treeSitterEngine, dir: '../tree-sitter', prefix: 'plugins/language-treesitter/', rank: 1 },
  ...languageProviders,
  { name: '@repometry/advisories', dir: '../advisories', prefix: 'advisories/', rank: 2 },
  { name: '@repometry/registry', dir: '../registry', prefix: 'registry/', rank: 2 },
  { name: '@repometry/actions-security', dir: '../actions-security', prefix: 'actions-security/', rank: 2 },
  { name: '@repometry/dockerfile', dir: '../dockerfile', prefix: 'dockerfile/', rank: 2 },
  { name: '@repometry/inspections', dir: '../inspections', prefix: inspectionPackagePrefix, rank: 2 },
  { name: '@repometry/report', dir: '../report', prefix: reportPackagePrefix, rank: 2 },
  { name: '@repometry/cli', dir: '.', prefix: '', rank: 4 },
  { name: 'repometry', dir: '../repometry', prefix: 'distributions/default/', rank: 5 },
  { name: '@repometry/all', dir: '../all', prefix: 'distributions/all/', rank: 5 },
].map(entry => {
  const manifest = JSON.parse(readFileSync(resolve(entry.dir, 'package.json'), 'utf8')) as
    Partial<Record<DependencyField, Record<string, string>>> & { exports?: Record<string, unknown> };
  return { ...entry, source: resolve(entry.dir, 'src/main/ts'), manifest,
    dependencies: Object.keys(manifest.dependencies ?? {}), exports: manifest.exports ?? {} };
});
export type Package = (typeof packages)[number];

/** The package a module path belongs to: the one with the longest matching prefix. */
export function packageOf(file: string): Package {
  return packages.filter(({ prefix }) => file.startsWith(prefix)).sort((a, b) => b.prefix.length - a.prefix.length)[0]!;
}

export const sourceFiles = packages.flatMap(({ source, prefix }) => readdirSync(source, { recursive: true, encoding: 'utf8' })
  .filter(file => file.endsWith('.ts')).map(file => prefix + file.split('\\').join('/')));
export const readSource = (file: string) => { const owner = packageOf(file); return readFileSync(join(owner.source, file.slice(owner.prefix.length)), 'utf8'); };

export function assertEngineOwner(owner: Package, specifier: string, context: string): void {
  const name = /^(@[^/]+\/[^/@]+|[^/@]+)(?:[/@]|$)/.exec(specifier)?.[1];
  const allowed = name === undefined ? undefined : engineOwners.get(name);
  assert.ok(allowed === undefined || allowed.includes(owner.name),
    `${context} uses language engine ${specifier}, which belongs to language plugins`);
}

/** The composition root: the one file of compose that may name the built-in plugins. */
export const compositionRoot = 'compose/built-ins.ts';

function languagePackages() {
  const languagePaths = workspaces.filter(workspace => workspace.startsWith('packages/language-'));
  return languagePaths.map(workspace => {
    const name = workspace.slice('packages/'.length);
    const id = name.slice('language-'.length);
    // The Babel provider had its own folder before it became a package.
    const prefix = id === 'javascript' ? 'plugins/language-js/' : 'plugins/language-treesitter/languages/' + id + '/';
    return { name: '@repometry/' + name, dir: '../' + name, prefix, rank: 2 };
  });
}
