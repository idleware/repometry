import { locateJsonSpans, pointer } from '../json-spans.js';
import { isRecord, readJson } from '../json.js';
import type { LockError, LockFormat, LockGraph, LockInput, LockPackage, Loss, PackageSource } from '../model.js';
import { npmPurl } from './js-package.js';
import { npmEdges, npmPackageName } from './npm-graph.js';
import type { NpmEntry } from './npm-graph.js';
import { configuredMirror, registryHost } from './public-registry.js';

export const npm: LockFormat = { id: 'npm', ecosystem: 'npm', files: ['package-lock.json', 'npm-shrinkwrap.json'],
  edges: true, direct: true, licenses: true, integrity: true };

const modernGit = /^(?:git(?:\+[^:]+)?:|git@|ssh:)/i;
const registry = 'registry.npmjs.org';
const gitReference = /^(?:git(?:\+[^:]+)?:|git@|ssh:|github:|gitlab:|bitbucket:|gist:)/i;
const localReference = /^(?:file|link|workspace):/i;
const httpReference = /^https?:\/\//i;
const alias = /^npm:(@[^/@]+\/[^/@]+|[^/@]+)@(.+)$/;
const categories = ['dev', 'optional', 'peer', 'devOptional', 'inBundle'] as const;
const installName = /^(?:@[^/@]+\/)?[^/@]+$/;

function nonblank(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

function declaredLicense(value: unknown): string | undefined {
  if (typeof value === 'string') return nonblank(value);
  if (isRecord(value)) return nonblank(value.type);
  if (!Array.isArray(value) || !value.length) return undefined;
  const choices = value.map(entry => isRecord(entry) ? nonblank(entry.type) : nonblank(entry));
  return choices.every(choice => choice !== undefined) ? choices.map(choice => `(${choice})`).join(' OR ') : undefined;
}

function resolution(ref: string | undefined, root: boolean, version: 1 | 2 | 3): PackageSource {
  if (root) return 'path';
  if (!ref) return 'unknown';
  if (/^workspace:/i.test(ref)) return 'workspace';
  if (version === 1 ? localReference.test(ref) : /^file:/i.test(ref)) return 'path';
  if ((version === 1 ? gitReference : modernGit).test(ref)) return 'git';
  if (/^(?:https?:\/\/)?registry\.npmjs\.org(?:\/|$)/i.test(ref)) return 'registry';
  if (httpReference.test(ref)) return 'url';
  // npm 5 and 6 can record a registry tarball relative to the registry itself.
  return version === 1 && /^(?:@[^/]+\/)?[^/]+\/-\/[^/]+\.tgz$/.test(ref) ? 'registry' : 'unknown';
}

function evidence(entry: NpmEntry, ref: string | undefined, source: PackageSource, installName: string | undefined,
  version: 1 | 2 | 3, input: LockInput): Pick<LockPackage, 'license' | 'integrity' | 'hasIntegrity' | 'installScripts'
    | 'deprecated' | 'publicRegistry' | 'mirrorRegistry' | 'sourceRevision' | 'installName'> {
  const license = version === 1 ? undefined : declaredLicense(entry.license ?? entry.licenses);
  const integrity = nonblank(entry.integrity);
  const revision = source === 'git' ? /#([a-f0-9]{40}|[a-f0-9]{64})$/i.exec(ref ?? '')?.[1] : undefined;
  return { ...(license === undefined ? {} : { license }), ...(integrity === undefined ? {} : { integrity }),
    ...(typeof entry.integrity === 'string' ? { hasIntegrity: entry.integrity.length > 0 } : {}),
    ...(typeof entry.hasInstallScript === 'boolean' ? { installScripts: entry.hasInstallScript } : {}),
    ...(typeof entry.deprecated === 'string' ? { deprecated: entry.deprecated } : {}),
    ...(input.detectPublicRegistry && source === 'registry' && registryHost(ref, registry) ? { publicRegistry: true } : {}),
    ...((source === 'registry' || source === 'url') && configuredMirror(ref, input.registryMirrors?.npm) ? { mirrorRegistry: true } : {}),
    ...(input.recordLocalPackageEvidence && revision !== undefined ? { sourceRevision: revision } : {}),
    ...(input.recordLocalPackageEvidence && installName !== undefined ? { installName } : {}) };
}

function packageGroups(entry: NpmEntry, version: 1 | 2 | 3): readonly string[] {
  const bundled = version === 1 && entry.bundled === true;
  const groups = categories.filter(category => entry[category] === true || (category === 'inBundle' && bundled));
  return groups.every(group => group === 'inBundle') ? ['prod', ...groups] : groups;
}

interface LocatedEntry {
  readonly path: string;
  readonly at: string;
  readonly entry: NpmEntry;
}

function modernEntries(lock: NpmEntry): LocatedEntry[] {
  if (!isRecord(lock.packages)) throw new Error('The npm lockfile must contain a packages object');
  return Object.entries(lock.packages).flatMap(([path, entry]) => isRecord(entry)
    ? [{ path, at: pointer(['packages', path]), entry }]
    : []);
}

function legacyManifest({ path, manifests }: LockInput): NpmEntry | undefined {
  const name = path.slice(0, path.lastIndexOf('/') + 1) + 'package.json';
  if (!manifests || !Object.hasOwn(manifests, name)) return undefined;
  const manifest = readJson(manifests[name]!);
  if (!isRecord(manifest)) throw new Error('The npm package manifest must be a JSON object');
  return manifest;
}

function legacyEntries(lock: NpmEntry, manifest: NpmEntry | undefined): LocatedEntry[] {
  const entries: LocatedEntry[] = [{ path: '', at: '', entry: {
    name: lock.name ?? manifest?.name, version: lock.version ?? manifest?.version,
    dependencies: manifest?.dependencies, devDependencies: manifest?.devDependencies,
    optionalDependencies: manifest?.optionalDependencies, peerDependencies: manifest?.peerDependencies,
  } }];
  const visit = (dependencies: unknown, parent: string, parts: readonly string[]): void => {
    if (!isRecord(dependencies)) return;
    for (const [name, entry] of Object.entries(dependencies)) {
      if (!isRecord(entry)) continue;
      // Names occupy exactly one npm installation slot, even when scoped.
      if (!installName.test(name) || /[\\\u0000]/.test(name) || name === '.' || name === '..') {
        throw new Error('Invalid npm dependency name');
      }
      const path = `${parent ? `${parent}/` : ''}node_modules/${name}`;
      const location = [...parts, 'dependencies', name];
      entries.push({ path, at: pointer(location), entry });
      visit(entry.dependencies, path, location);
    }
  };
  visit(lock.dependencies, '', []);
  return entries;
}

function describe({ path, entry }: LocatedEntry, lock: NpmEntry, version: 1 | 2 | 3, input: LockInput) {
  const installed = npmPackageName(path);
  const value = typeof entry.version === 'string' ? entry.version : undefined;
  const oldAlias = version === 1 ? alias.exec(value ?? '') : null;
  const versionIsReference = version === 1 && value !== undefined
    && (localReference.test(value) || gitReference.test(value) || httpReference.test(value));
  const ref = version === 1 ? nonblank(entry.resolved) ?? (versionIsReference ? value : undefined)
    : typeof entry.resolved === 'string' ? entry.resolved : undefined;
  const resolvedVersion = oldAlias?.[2] ?? (versionIsReference ? undefined : value ?? (path === '' ? nonblank(lock.version) : undefined));
  const name = nonblank(entry.name) ?? oldAlias?.[1] ?? installed
    ?? (path === '' ? nonblank(lock.name) ?? 'npm-project' : path.split('/').filter(Boolean).at(-1) ?? 'npm-project');
  const source = resolution(ref, installed === undefined, version);
  return { base: npmPurl(name, resolvedVersion), name, source, groups: packageGroups(entry, version),
    ...(resolvedVersion === undefined ? {} : { version: resolvedVersion }),
    ...evidence(entry, ref, source, installed === name ? undefined : installed, version, input) };
}

export function readNpm(input: LockInput): LockGraph | LockError {
  const lock = readJson(input.text);
  if (!isRecord(lock)) throw new Error('The npm lockfile must be a JSON object');
  const version = lock.lockfileVersion;
  if (version !== 1 && version !== 2 && version !== 3) {
    return { error: { code: 'unsupported-version', message: 'Expected npm lockfileVersion 1, 2 or 3' } };
  }
  const manifest = version === 1 ? legacyManifest(input) : undefined;
  const located = version === 1 ? legacyEntries(lock, manifest) : modernEntries(lock);
  const entries = new Map(located.map(({ path, entry }) => [path, entry]));
  const rows = located.filter(({ entry }) => entry.link !== true).map(row => ({ ...row, ...describe(row, lock, version, input) }));
  const counts = new Map<string, number>();
  for (const { base } of rows) counts.set(base, (counts.get(base) ?? 0) + 1);
  const ids = new Map(rows.map(({ path, base, name, version }) => [path, counts.get(base) === 1 ? base
    : npmPurl(name, version, [['install_path', '/' + path]])]));
  const { roots, direct, edges, missingRequired } = npmEdges(entries, ids, version);
  const knownDirect = version !== 1 || manifest !== undefined;
  const spans = locateJsonSpans(input.text, new Set(rows.map(({ at }) => at)), version === 1 ? 128 : 2);
  const packages = rows.map(({ path, at, entry: _entry, base: _base, ...metadata }): LockPackage => {
    const id = ids.get(path)!;
    return { ...metadata, id, ...spans.get(at) ?? { line: 1, endLine: 1 },
      direct: direct.has(id) ? true : knownDirect || path === '' ? false : 'unknown' };
  });
  const losses: Loss[] = [];
  if (missingRequired || (!knownDirect && rows.length > 1)) losses.push('edges');
  if (!knownDirect && rows.length > 1) losses.push('direct');
  if (!roots.length) losses.push('roots');
  if (version === 1) losses.push('licenses');
  return { format: 'npm', formatVersion: version, ecosystem: 'npm', packages, edges, roots, losses };
}
