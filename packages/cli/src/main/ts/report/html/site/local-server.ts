import { reportRevision, validSubjectId } from '@repometry/report/internal/json/validation/report.js';
import type { Report, ReportReader } from '@repometry/report/internal/json/validation/report.js';
import { siteSummary, viewerAssets } from './export-site.js';
import type { SiteOptions } from './export-site.js';
import { inspectionAsset } from '@repometry/report/internal/json/projections/inspection-details.js';
import { liveInspectionPage } from './inspection-pages.js';
import { commitSummary, orderSummaries, withCommitMetadata } from '@repometry/report/internal/json/projections/commit-summary.js';
import type { CommitSummary } from '@repometry/report/internal/json/wire/summary-model.js';

import { dependencyAssetRoute, loadDependencyAsset } from './dependency-assets.js';
import type { DependencyAssetFiles } from './dependency-assets.js';
import { versionAssets } from './asset-versions.js';
import { serveAssets } from './server.js';
import { sourceResponse } from './source-route.js';
import type { SourceAccess } from './source-route.js';

export async function serveSite(reader: ReportReader, port: number,
  options: SiteOptions = {}, source?: SourceAccess): Promise<{ url: string; close: () => void }> {
  options.progress?.phase('Reading the saved inspections.', 'reading the inspections');
  const indexed = await reader.listSummaries?.();
  const reports = indexed ? [] : await reader.list();
  options.progress?.phase(`Reading the history of ${(indexed ?? reports).length.toLocaleString('en-US')} commits.`, 'reading the history');
  const commits = new Map(reports.filter(report => report.subject.kind === 'commit').map(report => [report.subject.id, report]));
  const rows = orderSummaries(await withCommitMetadata(indexed ?? [...commits.values()].map(commitSummary), options.readCommitMetadata));
  const files = await viewerAssets(rows, options);
  files.set('index.html', Buffer.from(files.get('index.html')!.toString('utf8')
    .replace('name="repometry-view" content="private"', 'name="repometry-view" content="local"')));
  files.set('summary.json', siteSummary(rows, options, liveInspectionPath, 'live'));
  versionAssets(files);
  // Resolve advertised inventory files, index and parts, through a report that lists them. No inventory is loaded at
  // startup. The inventories of the inspections served last stay encoded, by revision, since a page asks for an index
  // and then for its parts; their files are named by their content, so any of them serves a name it holds.
  const dependencySources = new Map<string, string>();
  const encoded = new Map<string, Promise<DependencyAssetFiles | undefined>>();
  const readAdvisory = reader.readAdvisory?.bind(reader);
  function dependencies(inspection: Report, revision: string): Promise<DependencyAssetFiles | undefined> {
    const sha = inspection.subject.id;
    const key = `${sha}-${revision}`;
    const known = encoded.get(key);
    if (known) return known;
    const files = loadDependencyAsset(inspection, readAdvisory).then(asset => {
      for (const name of asset?.files.keys() ?? []) dependencySources.set(name, sha);
      return asset;
    });
    files.catch(() => encoded.delete(key));
    encoded.set(key, files);
    if (encoded.size > recentInventories) encoded.delete(encoded.keys().next().value!);
    return files;
  }
  async function dependencyFile(name: string): Promise<Uint8Array | undefined> {
    for (const files of [...encoded.values()]) {
      const bytes = (await files.catch(() => undefined))?.files.get(name);
      if (bytes) return bytes;
    }
    const sha = dependencySources.get(name);
    const inspection = sha === undefined ? undefined : await read(sha);
    return inspection && (await dependencies(inspection, reportRevision(inspection)))?.files.get(name);
  }
  async function read(sha: string): Promise<Report | undefined> {
    if (!validSubjectId('commit', sha)) return undefined;
    if (!indexed) return commits.get(sha);
    try {
      return await reader.read({ kind: 'commit', id: sha });
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    }
  }
  async function asset(name: string): Promise<Uint8Array | undefined> {
    if (name.startsWith('sources/')) return sourceResponse(name, source, async (revision, path) => {
      const report = await read(revision);
      return report !== undefined && sourceListed(report, path);
    });
    if (name === 'summary.json' && reader.listSummaries) {
      return siteSummary(await withCommitMetadata(await reader.listSummaries(), options.readCommitMetadata), options, liveInspectionPath, 'live');
    }
    if (dependencyAssetRoute.test(name)) return dependencyFile(name);
    const versioned = /^inspection\/([a-f0-9]+)-([a-f0-9]{64})\.json$/.exec(name);
    if (versioned) {
      const inspection = await read(versioned[1]!);
      if (!inspection || reportRevision(inspection) !== versioned[2]) return undefined;
      const asset = await dependencies(inspection, versioned[2]!);
      return liveInspectionPage(inspectionAsset(inspection, options, asset?.path));
    }
    return files.get(name);
  }
  return serveAssets(port, asset, source?.close);
}

/** How many inspections keep their encoded inventory, so the parts a page asks for right after the index are at hand. */
const recentInventories = 8;

function liveInspectionPath({ sha, revision }: CommitSummary): string | undefined {
  return revision === undefined ? undefined : `inspection/${sha}-${revision}.json`;
}

function sourceListed(report: Report, path: string): boolean {
  return (report.pluginData?.inventory ?? []).some(file => file.path === path)
    || report.measurements.some(row => row.path === path)
    || report.diagnostics.some(row => row.path === path)
    || (report.findings ?? []).some(row => row.path === path || row.related?.some(location => location.path === path));
}
