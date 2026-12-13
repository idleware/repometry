import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';
import { comparePaths } from '@repometry/core/internal/model/snapshot.js';
import { validateExportedSummary } from '../../json/validation/summary-validation.js';
import { inspectionSectionsRoute } from '../../json/wire/inspection-sections.js';
import { inspectionStringsRoute } from '../../json/wire/inspection-strings.js';
import { decodeViewerSummary, summaryBlockRoute } from '../../json/wire/viewer-summary.js';
import { inspectionPathRoute } from '../../json/wire/inspection-path-index.js';
import { inspectionPageRoute, packedIndexRoute } from '../../json/wire/inspection-pages.js';
import { inspectionRowsRoute } from '../../json/wire/inspection-parts.js';
import { dependencyAssetRoute } from './dependency-assets.js';

export const exportManifestName = 'export-files.json';
const exportManifestSchema = 'urn:repometry:schema:viewer-export-files:1';
const assetDirectories = new Set(['details', 'dependencies', 'history']);
const legacyRootNames = new Set(['summary.json', 'pulls.json', 'viewer-pulls.css']);
const legacyModuleName = /^viewer(?:-[a-z0-9]+)*\.js$/;
const rootAssetName = /^[a-z0-9][a-z0-9.-]*\.(?:js|css|json|html|svg)$/;

export function dataAsset(path: string): boolean {
  return /^(?:details\/(?:[a-f0-9]{40}|[a-f0-9]{64})-[a-f0-9]{64}\.json)$/.test(path)
    || sharedInspectionAsset(path) || inspectionRowsRoute.test(path) || dependencyAssetRoute.test(path) || summaryBlockRoute.test(path);
}

function sharedInspectionAsset(path: string): boolean {
  return inspectionSectionsRoute.test(path) || inspectionStringsRoute.test(path) || inspectionPathRoute.test(path)
    || packedIndexRoute.test(path) || inspectionPageRoute.test(path);
}

export function exportManifest(paths: Iterable<string>): Buffer {
  const files = [...new Set([...paths, exportManifestName])].sort(comparePaths);
  return Buffer.from(JSON.stringify({ schema: exportManifestSchema, files }) + '\n');
}

export function ownedPaths(value: unknown): ReadonlySet<string> {
  if (!isRecord(value) || value.schema !== exportManifestSchema || !Array.isArray(value.files)
    || !value.files.every(path => typeof path === 'string' && (rootAssetName.test(path) || dataAsset(path)))) {
    throw new Error('Invalid viewer export file list');
  }
  const paths = new Set<string>(value.files);
  if (paths.size !== value.files.length || ![exportManifestName, 'index.html', 'summary.json'].every(name => paths.has(name))) {
    throw new Error('Invalid viewer export file list');
  }
  return paths;
}

async function readJson(path: string): Promise<unknown> {
  const text = await readFile(path, 'utf8');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export async function readExportDestination(destination: string, viewerFiles: ReadonlyMap<string, Buffer>) {
  const entries = await readdir(destination, { withFileTypes: true });
  const files = new Set<string>();
  const directories = new Set<string>();
  if (!entries.length) return { files, directories };
  if (!entries.some(entry => entry.name === 'summary.json' && entry.isFile())
    || !validateExportedSummary(decodeViewerSummary(await readJson(join(destination, 'summary.json'))))) {
    throw new Error('Choose an empty viewer directory or an existing Repometry export');
  }
  const manifest = entries.find(entry => entry.name === exportManifestName);
  const owned = manifest?.isFile() ? ownedPaths(await readJson(join(destination, exportManifestName))) : undefined;
  for (const entry of entries) {
    const { name } = entry;
    if (entry.isDirectory() && assetDirectories.has(name)) {
      directories.add(name);
      await readAssetDirectory(destination, name, owned, files);
      continue;
    }
    const allowed = owned === undefined ? viewerFiles.has(name) || legacyRootNames.has(name) || legacyModuleName.test(name) : owned.has(name);
    if (!entry.isFile() || !allowed) throw new Error('Use a dedicated viewer destination containing only Repometry export files');
    files.add(name);
  }
  return { files, directories };
}

async function readAssetDirectory(destination: string, name: string, owned: ReadonlySet<string> | undefined, files: Set<string>) {
  for (const asset of await readdir(join(destination, name), { withFileTypes: true })) {
    const path = name + '/' + asset.name;
    if (!asset.isFile() || !dataAsset(path) || (owned !== undefined && !owned.has(path))) {
      throw new Error(`The viewer ${name} directory contains files outside the export`);
    }
    files.add(path);
  }
}
