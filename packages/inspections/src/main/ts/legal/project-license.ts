import { posix } from 'node:path';
import type { FindingResult } from '@repometry/core/internal/engine/author-contracts.js';
import type { DataContract } from '@repometry/core/internal/engine/plugin.js';
import type { FindingResult as StoredFindingResult } from '@repometry/core/internal/model/finding.js';
import { findingResult as storedFindings } from '@repometry/core/internal/model/finding.js';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { checkedProjectLicense, isLicenseDocument, isLicenseEvidenceDocument, licenseFileReference, projectLicenseDeclaration, projectLicenseResultId, publicNpmRootWithoutLicense, referencedLicense } from '@repometry/core/internal/model/project-license.js';
import { evidenceDirectory } from '@repometry/core/internal/model/project-license-scope.js';
import type { SourceFile } from '@repometry/core/internal/model/source.js';
import { maxLicenseLength } from './dependencies.js';
import { identifyLicenseText } from './license-fingerprint.js';
import { isSpdxLicenseExpression, matchesLicenseExpression } from './policy.js';

export const projectLicenseCheck = 'project-license';

type DocumentEvidence = { readonly path: string; readonly kind: 'unknown' }
  | { readonly path: string; readonly kind: 'identified'; readonly ids: readonly string[] };

type ProjectLicenseEvidence = {
  readonly evidence: readonly DocumentEvidence[];
  readonly rootReferences?: readonly string[];
};

export const projectLicenseResultSchema = {
  type: 'object', required: ['findings', 'measurements', 'evidence'],
  properties: {
    findings: { type: 'array' },
    measurements: { type: 'array' },
    rootReferences: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', minLength: 1 } },
    evidence: { type: 'array', items: { type: 'object', required: ['path', 'kind'],
      properties: {
        path: { type: 'string', minLength: 1 },
        kind: { enum: ['identified', 'unknown'] },
        ids: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
      } } },
  },
} as const;

export const projectLicenseResult: DataContract<StoredFindingResult & ProjectLicenseEvidence> = {
  ...storedFindings, id: projectLicenseResultId,
  accepts(value): value is StoredFindingResult & ProjectLicenseEvidence {
    return storedFindings.accepts(value) && isRecord(value) && Array.isArray(value.evidence)
      && (value.rootReferences === undefined || Array.isArray(value.rootReferences)
        && value.rootReferences.every(path => typeof path === 'string' && path !== ''))
      && value.evidence.every(item => isRecord(item) && typeof item.path === 'string'
        && (item.kind === 'unknown' || item.kind === 'identified' && Array.isArray(item.ids)
          && item.ids.length > 0 && item.ids.every(id => typeof id === 'string' && id !== '')));
  },
};

export function checkProjectLicense(files: readonly SourceFile[]): FindingResult & ProjectLicenseEvidence {
  const declarations = projectDeclarations(files);
  const references = new Set([...declarations].map(([path, declaration]) => referencedLicense(path, declaration)));
  const evidence = readLicenseDocuments(files, references);
  const { documents, conventional, paths } = evidence;
  const findings: FindingResult['findings'][number][] = [];
  const npmRoot = files.find(publicNpmRootWithoutLicense);
  const roots = files.filter(({ path }) => path === npmRoot?.path || declarations.has(path) || (paths.has(path) && isLicenseDocument(path)));
  const first = roots.find(({ path }) => evidenceDirectory(path) === '.' && isLicenseDocument(path))
    ?? roots.find(({ path }) => evidenceDirectory(path) === '.') ?? roots[0];
  if (first === undefined) return { findings, measurements: [], evidence: documents };
  const undocumented = [...declarations].find(([path, declaration]) => licenseFileReference.test(declaration)
    ? !hasLicenseReference(path, declaration, paths) : nearestLicense(conventional, posix.dirname(path)) === undefined);
  if (npmRoot && !conventional.has('.')) {
    findings.push({ check: projectLicenseCheck, level: 'medium', path: npmRoot.path, anchor: 'missing-root',
      message: 'Add a LICENSE, LICENCE, COPYING or UNLICENSE file for this package.' });
  } else if (undocumented !== undefined) {
    findings.push({ check: projectLicenseCheck, level: 'medium', path: undocumented[0], anchor: 'missing-root',
      message: licenseFileReference.test(undocumented[1]) ? 'Add the license file named in this package manifest.'
        : 'Add a LICENSE, LICENCE, COPYING or UNLICENSE file for this package.' });
  }
  for (const [path, declaration] of declarations) {
    const finding = checkDeclaration(path, declaration, evidence);
    if (finding) findings.push(finding);
  }
  const rootReferences = [...new Set([...declarations].flatMap(([path, declaration]) => {
    const file = path.includes('/') ? undefined : referencedLicense(path, declaration);
    return file !== undefined && paths.has(file) ? [file] : [];
  }))];
  return { findings, measurements: [{ definition: checkedProjectLicense, target: 'file', path: first.path, value: 1 }],
    evidence: documents, ...(rootReferences.length ? { rootReferences } : {}) };
}

function readLicenseDocuments(files: readonly SourceFile[], references: ReadonlySet<string | undefined>) {
  const evidence: DocumentEvidence[] = [];
  const conventional = new Map<string, Set<string>>();
  const subtree = new Map<string, Set<string>>();
  const documents = files.filter(({ path }) => isLicenseEvidenceDocument(path) || references.has(path));
  const decoder = new TextDecoder();
  const packages = new Set(files.filter(({ path }) => !isLicenseEvidenceDocument(path) || isLicenseDocument(path))
    .map(({ path }) => evidenceDirectory(path)));
  for (const { path, bytes } of documents) {
    const directory = evidenceDirectory(path);
    const ids = identifyLicenseText(decoder.decode(bytes));
    evidence.push(ids.length ? { path, kind: 'identified', ids } : { path, kind: 'unknown' });
    if (!isLicenseDocument(path)) {
      if (isLicenseEvidenceDocument(path)) recordAncestors(subtree, directory, ids, packages);
      continue;
    }
    recordLicenses(conventional, directory, ids);
  }
  return { documents: evidence, conventional, subtree, paths: new Set(documents.map(({ path }) => path)) };
}

function recordAncestors(subtree: Map<string, Set<string>>, directory: string, ids: readonly string[], packages: ReadonlySet<string>): void {
  if (ids.length === 0) return;
  for (let parent = directory; ; parent = posix.dirname(parent)) {
    recordLicenses(subtree, parent, ids);
    if (packages.has(parent) || parent === '.' || parent === '/') break;
  }
}

function projectDeclarations(files: readonly SourceFile[]): ReadonlyMap<string, string> {
  return new Map(files.flatMap(file => {
    const declaration = projectLicenseDeclaration(file);
    if (declaration === undefined || declaration.length > maxLicenseLength) return [];
    const manifest = posix.basename(file.path);
    const fileReference = (manifest === 'package.json' || manifest === 'composer.json') && licenseFileReference.test(declaration);
    return isSpdxLicenseExpression(declaration) || fileReference ? [[file.path, declaration] as const] : [];
  }));
}

function checkDeclaration(path: string, declaration: string, { conventional, subtree }: ReturnType<typeof readLicenseDocuments>):
  FindingResult['findings'][number] | undefined {
  if (licenseFileReference.test(declaration)) return undefined;
  const directory = posix.dirname(path);
  const nearest = nearestLicense(conventional, directory);
  const documented = new Set([...(nearest ?? []), ...(subtree.get(directory) ?? [])]);
  if (!documented.size || matchesLicenseExpression(declaration, documented)) return undefined;
  const message = `This manifest declares ${JSON.stringify(declaration)}, while its license files match ${[...documented].sort().join(', ')}.`;
  return { check: projectLicenseCheck, level: 'medium', path, anchor: 'manifest-disagrees', message };
}

function hasLicenseReference(path: string, declaration: string, licensePaths: ReadonlySet<string>): boolean {
  const reference = referencedLicense(path, declaration);
  return reference !== undefined && licensePaths.has(reference);
}

function recordLicenses(directories: Map<string, Set<string>>, directory: string, licenseIds: readonly string[]): void {
  const found = directories.get(directory);
  if (found) {
    for (const id of licenseIds) found.add(id);
  } else directories.set(directory, new Set(licenseIds));
}

function nearestLicense(documents: ReadonlyMap<string, ReadonlySet<string>>, directory: string): ReadonlySet<string> | undefined {
  for (let current = directory; ; current = posix.dirname(current)) {
    const ids = documents.get(current);
    if (ids !== undefined || current === '.' || current === '/') return ids;
  }
}
