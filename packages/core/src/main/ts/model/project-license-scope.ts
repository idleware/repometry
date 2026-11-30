import { posix } from 'node:path';
import { isLicenseDocument, isLicenseEvidenceDocument, isProjectLicenseInput, isReuseLicenseDocument, projectLicenseDeclaration, projectLicenseResultId, publicNpmRootWithoutLicense, referenceFromManifest, referencedLicense } from './project-license.js';
import { isRecord } from './plugin-data.js';
import { isClaimedText } from './source.js';
import type { SourceFile } from './source.js';
import { tomlWorkspace } from './toml-license.js';

const utf8 = new TextDecoder('utf-8', { fatal: true });
export function evidenceDirectory(path: string): string {
  const directory = posix.dirname(path);
  return isReuseLicenseDocument(path) ? posix.dirname(directory) : directory;
}

export interface RootProjectLicense {
  readonly license?: string;
  readonly licenseFile?: string;
}

export function rootProjectLicense(products: unknown): RootProjectLicense | undefined {
  if (!isRecord(products)) return undefined;
  const rows = products[projectLicenseResultId];
  if (!Array.isArray(rows)) return undefined;
  const documents = rows.flatMap(row => {
    if (!isRecord(row) || !isRecord(row.value) || !Array.isArray(row.value.evidence)) return [];
    const references = Array.isArray(row.value.rootReferences) ? new Set(row.value.rootReferences.filter(path =>
      typeof path === 'string' && referencedLicense('package.json', 'SEE LICENSE IN ' + path) === path)) : new Set();
    return row.value.evidence.flatMap((item: unknown) => {
      if (!isRecord(item) || typeof item.path !== 'string'
        || (!references.has(item.path) && (evidenceDirectory(item.path) !== '.' || !isLicenseDocument(item.path)))
        || (item.kind !== 'identified' && item.kind !== 'unknown')) return [];
      const ids = item.kind === 'identified' && Array.isArray(item.ids)
        ? item.ids.filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9.+-]*$/.test(id)) : [];
      return [{ path: item.path, ids }];
    });
  });
  if (!documents.length) return undefined;
  const identified = documents.filter(({ ids }) => ids.length);
  const ids = new Set(identified.flatMap(document => document.ids));
  const license = ids.size === 1 ? ids.values().next().value : undefined;
  const sources = identified.length ? identified : documents;
  const direct = sources.find(({ path }) => !path.includes('/'));
  const licenseFile = sources.length === 1 || license !== undefined ? (direct ?? sources[0])?.path : undefined;
  if (!license && !licenseFile) return undefined;
  return { ...(license === undefined ? {} : { license }), ...(licenseFile === undefined ? {} : { licenseFile }) };
}

export function projectLicenseReferences(input: readonly SourceFile[]): ReadonlySet<string> {
  return projectLicenseScope(input).referenced;
}

export function scopedProjectLicenseFiles(input: readonly SourceFile[]): readonly SourceFile[] {
  const { projects, referenced, files } = projectLicenseScope(input);
  const projectFolders = new Set(['.', ...projects.map(({ path }) => posix.dirname(path))]);
  const declarations = new Set(projects.filter(file => projectLicenseDeclaration(file) !== undefined || publicNpmRootWithoutLicense(file)).map(({ path }) => path));
  const possible = input.filter(file => {
    const { path } = file;
    if (referenced.has(path)) return isClaimedText(file.bytes);
    if (!files.has(file)) return false;
    if (!isLicenseEvidenceDocument(path)) return declarations.has(path);
    const parent = evidenceDirectory(path);
    return projectFolders.has(parent) || !isLicenseDocument(path) && withinMember(parent, projectFolders);
  });
  return possible.some(({ path }) => isLicenseDocument(path) || declarations.has(path)) ? possible : [];
}

function projectLicenseScope(input: readonly SourceFile[]) {
  const files = input.filter(isProjectLicenseInput);
  const rootManifests = files.filter(({ path }) => !path.includes('/') && !isLicenseEvidenceDocument(path));
  const workspaces = new Map(rootManifests.map(file => [file.path, workspaceMembers(file)]));
  const manifest = (path: string) => {
    if (!path.includes('/')) return true;
    const workspace = workspaces.get(posix.basename(path));
    return workspace?.(posix.dirname(path)) ?? false;
  };
  const projects = files.filter(({ path }) => !isLicenseEvidenceDocument(path) && manifest(path));
  const referenced = new Set(projects.flatMap(file => {
    const reference = referenceFromManifest(file);
    return reference === undefined ? [] : [reference];
  }));
  return { projects, referenced, files: new Set(files) };
}

function withinMember(directory: string, members: ReadonlySet<string>): boolean {
  for (let current = directory; current !== '.' && current !== '/'; current = posix.dirname(current)) {
    if (members.has(current)) return true;
  }
  return false;
}

function workspaceMembers(file: SourceFile): (directory: string) => boolean {
  try {
    const text = utf8.decode(file.bytes);
    if (file.path === 'package.json') return npmMembers(JSON.parse(text));
    if (file.path === 'composer.json') return composerMembers(JSON.parse(text));
    if (file.path === 'Cargo.toml' || file.path === 'pyproject.toml') {
      const { members, exclude } = tomlWorkspace(text, file.path === 'Cargo.toml' ? 'workspace' : 'tool.uv.workspace');
      return matchMembers(members, exclude);
    }
  } catch {
    return () => false;
  }
  return () => false;
}

function npmMembers(manifest: unknown) {
  if (!isRecord(manifest)) return () => false;
  const workspace = manifest.workspaces;
  const patterns = isRecord(workspace) ? workspace.packages : workspace;
  const declared = Array.isArray(patterns) ? patterns.filter((value): value is string => typeof value === 'string') : [];
  return matchMembers(declared.filter(pattern => !pattern.startsWith('!')), declared.flatMap(pattern => pattern.startsWith('!') ? [pattern.slice(1)] : []));
}

function composerMembers(manifest: unknown) {
  if (!isRecord(manifest)) return () => false;
  const repositories = manifest.repositories;
  const entries = Array.isArray(repositories) ? repositories : isRecord(repositories) ? Object.values(repositories) : [];
  const paths = entries.flatMap(entry => isRecord(entry) && entry.type === 'path' && typeof entry.url === 'string' ? [entry.url] : []);
  return matchMembers(paths, []);
}

function matchMembers(members: readonly string[], exclude: readonly string[]) {
  const include = workspacePatterns(members);
  const omitted = workspacePatterns(exclude);
  return (directory: string) => include.some(pattern => posix.matchesGlob(directory, pattern))
    && !omitted.some(pattern => posix.matchesGlob(directory, pattern));
}

function workspacePatterns(values: readonly string[]): string[] {
  return values.map(value => value.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')).filter(pattern =>
    pattern !== '' && !/^[A-Za-z]:|[\\\0]/.test(pattern) && pattern.split('/').every(segment => segment && segment !== '..'));
}
