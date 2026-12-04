import { basename } from 'node:path';
import { decodeViewerSummary } from '@repometry/report/internal/json/wire/viewer-summary.js';
import { validateExportedSummary } from '@repometry/report/internal/json/validation/summary-validation.js';
import { GitBlobReader } from '../api/git/git.js';
import { repositoryName } from '../compose/sources.js';
import { versionAssets } from '../report/html/site/asset-versions.js';
import { dataAsset, exportManifestName, ownedPaths } from '../report/html/site/export-destination.js';
import { viewerAssets } from '../report/html/site/export-site.js';
import { serveExportedAssets } from '../report/html/site/exported-server.js';
import type { SourceAccess } from '../report/html/site/source-route.js';

/** A Git tree can hold the same prepared data published to a static host. Serve executable assets from this installation. */
export async function tryGitExport(directory: string, revision: string, port: number, title: string | undefined,
  localSources?: () => SourceAccess) {
  const blobs = new GitBlobReader(directory);
  let sources: SourceAccess | undefined;
  const close = () => { blobs.close(); sources?.close?.(); };
  try {
    const tree = await blobs.id(`${revision}^{tree}`);
    if (!tree) throw new Error(`${revision} is not a commit or tree in ${directory}`);
    const blob = async (name: string) => (await blobs.read([`${tree}:${name}`]))[0];
    // The usual store remains live even when it also contains an export.
    if (await blobs.id(tree + ':manifest.json')) { close(); return undefined; }
    const manifest = await blob(exportManifestName);
    if (!manifest) { close(); return undefined; }
    const paths = ownedPaths(JSON.parse(manifest.toString('utf8')));
    const bytes = await blob('summary.json');
    const summary = bytes && decodeViewerSummary(JSON.parse(bytes.toString('utf8')));
    if (!bytes || !validateExportedSummary(summary)) throw new Error('Invalid exported Git summary');
    const assets = await viewerAssets(summary.commits, { title, repository: repositoryName(summary.sources) ?? basename(directory) });
    assets.set('summary.json', bytes);
    if (paths.has('pulls.json')) {
      const pulls = await blob('pulls.json');
      if (!pulls) throw new Error('Missing exported Git pull reviews');
      assets.set('pulls.json', pulls);
    }
    versionAssets(assets);
    if (summary.sources?.provider === 'local' && summary.sources.url === './sources/{revision}/{path}') sources = localSources?.();
    const file = async (name: string) => assets.get(name) ?? (paths.has(name) && dataAsset(name) ? blob(name) : undefined);
    return await serveExportedAssets(summary, file, port, sources, close);
  } catch (error) {
    close();
    throw error;
  }
}
