import { posix } from 'node:path';
import { isLicenseDocument, isLicenseEvidenceDocument, isProjectLicenseInput, isReuseLicenseDocument, projectLicenseDeclaration, projectLicenseResultId, publicNpmRootWithoutLicense, referenceFromManifest, referencedLicense } from './project-license.js';
import { isRecord } from './plugin-data.js';
import { isClaimedText } from './source.js';
import type { SourceFile } from './source.js';
import { workspaceMembers } from './project-workspaces.js';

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
      if (!isRecord(item) || typeof item.path !== 'string') return [];
      if (!references.has(item.path) && !isRootLicenseDocument(item.path)) return [];
      if (item.kind !== 'identified' && item.kind !== 'unknown') return [];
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

function isRootLicenseDocument(path: string): boolean {
  return evidenceDirectory(path) === '.' && isLicenseDocument(path);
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
