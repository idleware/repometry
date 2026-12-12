import { isRecord } from '../json.js';
import type { LockInput, LockPackage, PackageSource } from '../model.js';
import { npmPurl } from './js-package.js';
import { npmPackageName } from './npm-graph.js';
import type { NpmEntry } from './npm-graph.js';
import { configuredMirror, registryHost } from './public-registry.js';

const modernGit = /^(?:git(?:\+[^:]+)?:|git@|ssh:)/i;
const registry = 'registry.npmjs.org';
const gitReference = /^(?:git(?:\+[^:]+)?:|git@|ssh:|github:|gitlab:|bitbucket:|gist:)/i;
const localReference = /^(?:file|link|workspace):/i;
const httpReference = /^https?:\/\//i;
const alias = /^npm:(@[^/@]+\/[^/@]+|[^/@]+)@(.+)$/;
const categories = ['dev', 'optional', 'peer', 'devOptional', 'inBundle'] as const;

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

// Reference patterns in the order they decide the source; npm 5 and 6 can also record a registry tarball relative to the
// registry itself.
const registryReference = /^(?:https?:\/\/)?registry\.npmjs\.org(?:\/|$)/i;
const modernSources: readonly (readonly [RegExp, PackageSource])[] = [[/^workspace:/i, 'workspace'], [/^file:/i, 'path'],
  [modernGit, 'git'], [registryReference, 'registry'], [httpReference, 'url']];
const legacySources: readonly (readonly [RegExp, PackageSource])[] = [[/^workspace:/i, 'workspace'], [localReference, 'path'],
  [gitReference, 'git'], [registryReference, 'registry'], [httpReference, 'url'], [/^(?:@[^/]+\/)?[^/]+\/-\/[^/]+\.tgz$/, 'registry']];

function resolution(ref: string | undefined, root: boolean, version: 1 | 2 | 3): PackageSource {
  if (root) return 'path';
  if (!ref) return 'unknown';
  return (version === 1 ? legacySources : modernSources).find(([pattern]) => pattern.test(ref))?.[1] ?? 'unknown';
}

/** What the entry records about itself. */
function recorded(entry: NpmEntry, version: 1 | 2 | 3): Pick<LockPackage, 'license' | 'integrity' | 'hasIntegrity'
  | 'installScripts' | 'deprecated'> {
  const license = version === 1 ? undefined : declaredLicense(entry.license ?? entry.licenses);
  const integrity = nonblank(entry.integrity);
  return { ...(license === undefined ? {} : { license }), ...(integrity === undefined ? {} : { integrity }),
    ...(typeof entry.integrity === 'string' ? { hasIntegrity: entry.integrity.length > 0 } : {}),
    ...(typeof entry.hasInstallScript === 'boolean' ? { installScripts: entry.hasInstallScript } : {}),
    ...(typeof entry.deprecated === 'string' ? { deprecated: entry.deprecated } : {}) };
}

/** Where the package comes from, as far as the caller asks. */
function origin(ref: string | undefined, source: PackageSource, installName: string | undefined, input: LockInput):
  Pick<LockPackage, 'publicRegistry' | 'mirrorRegistry' | 'sourceRevision' | 'installName'> {
  const revision = source === 'git' ? /#([a-f0-9]{40}|[a-f0-9]{64})$/i.exec(ref ?? '')?.[1] : undefined;
  const local = input.recordLocalPackageEvidence;
  const npmjs = input.detectPublicRegistry && source === 'registry' && registryHost(ref, registry);
  const mirror = (source === 'registry' || source === 'url') && configuredMirror(ref, input.registryMirrors?.npm);
  return { ...(npmjs ? { publicRegistry: true } : {}), ...(mirror ? { mirrorRegistry: true } : {}),
    ...(local && revision !== undefined ? { sourceRevision: revision } : {}), ...(local && installName !== undefined ? { installName } : {}) };
}

function packageGroups(entry: NpmEntry, version: 1 | 2 | 3): readonly string[] {
  const bundled = version === 1 && entry.bundled === true;
  const groups = categories.filter(category => entry[category] === true || (category === 'inBundle' && bundled));
  return groups.every(group => group === 'inBundle') ? ['prod', ...groups] : groups;
}

export interface LocatedEntry {
  readonly path: string;
  readonly at: string;
  readonly entry: NpmEntry;
}

export function describe({ path, entry }: LocatedEntry, lock: NpmEntry, version: 1 | 2 | 3, input: LockInput) {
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
    ...recorded(entry, version), ...origin(ref, source, installed === name ? undefined : installed, input) };
}
