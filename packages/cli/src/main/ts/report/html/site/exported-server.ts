import type { ViewerSummary } from '@repometry/report/internal/json/wire/viewer-summary.js';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import { inspectionDecoder } from '@repometry/report/internal/json/wire/inspection-delta.js';
import { inspectionSectionsRoute } from '@repometry/report/internal/json/wire/inspection-sections.js';
import { inspectionStringsRoute } from '@repometry/report/internal/json/wire/inspection-strings.js';
import { decodeViewerSummary, readSummaryBlocks, summaryBlockRoute } from '@repometry/report/internal/json/wire/viewer-summary.js';
import { inspectionPathRoute } from '@repometry/report/internal/json/wire/inspection-path-index.js';
import { inspectionPageRoute, packedIndexRoute } from '@repometry/report/internal/json/wire/inspection-pages.js';
import { inspectionRowsRoute } from '@repometry/report/internal/json/wire/inspection-parts.js';
import { unpackJson } from '@repometry/report/internal/json/wire/compact-json.js';
import { validateExportedSummary } from '@repometry/report/internal/json/validation/summary-validation.js';
import { dependencyAssetRoute } from './dependency-assets.js';
import { serveAssets } from './server.js';
import { sourceResponse } from './source-route.js';
import type { SourceAccess } from './source-route.js';

export async function readExportedSummary(directory: string) {
  const path = join(directory, 'summary.json');
  const index = join(directory, 'index.html');
  try {
    if (!(await lstat(index)).isFile() || !(await lstat(path)).isFile()) return undefined;
    const value = decodeViewerSummary(JSON.parse(await readFile(path, 'utf8')));
    return validateExportedSummary(value) ? value : undefined;
  } catch (error) {
    if (error instanceof SyntaxError || missing(error)) return undefined;
    throw error;
  }
}

export async function serveExportedSite(directory: string, port: number, access?: SourceAccess) {
  const root = await realpath(directory);
  const summary = await readExportedSummary(root);
  if (!summary) throw new Error(`No exported report at ${directory}`);
  const local = summary.sources?.provider === 'local' && summary.sources.url === './sources/{revision}/{path}' ? access : undefined;

  async function file(name: string): Promise<Buffer | undefined> {
    if (name !== 'summary.json' && name !== 'pulls.json' && !/^[A-Za-z0-9_-]+\.(?:html|css|js|svg)$/.test(name)
      && !/^details\/[a-f0-9]+-[a-f0-9]{64}\.json$/.test(name)
      && !inspectionSectionsRoute.test(name) && !inspectionStringsRoute.test(name) && !inspectionPathRoute.test(name)
      && !packedIndexRoute.test(name) && !inspectionPageRoute.test(name) && !inspectionRowsRoute.test(name) && !dependencyAssetRoute.test(name) && !summaryBlockRoute.test(name)) {
      return undefined;
    }
    const path = join(root, name);
    try {
      if (!(await lstat(path)).isFile() || !((await realpath(path)).startsWith(root + sep))) return undefined;
      return readFile(path);
    } catch (error) {
      if (missing(error)) return undefined;
      throw error;
    }
  }

  return serveExportedAssets(summary, file, port, local, access?.close);
}

export async function serveExportedAssets(summary: ViewerSummary, file: (name: string) => Promise<Buffer | undefined>,
  port: number, local?: SourceAccess, cleanup?: () => void) {
  const details = new Map(summary.commits.map(row => [row.sha, row.detail]));
  let older: Promise<void> | undefined;
  async function detailAt(revision: string) {
    if (!details.has(revision) && summary.blocks) {
      older ??= readSummaryBlocks(summary, async name => {
        const bytes = await file(name);
        return bytes && JSON.parse(bytes.toString('utf8')) as unknown;
      }).then(blocks => {
        for (const block of blocks) for (const row of block.commits) details.set(row.sha, row.detail);
      }).catch(() => { older = undefined; });
      await older;
    }
    return details.get(revision);
  }
  const decode = inspectionDecoder(async name => (await file(name))?.toString('utf8'), file);
  return serveAssets(port, async name => {
    if (!name.startsWith('sources/')) return file(name);
    return sourceResponse(name, local, async (revision, path) => {
      if (summary.change) {
        const { review, files } = summary.change;
        return (revision === review.head && files.some(file => file.path === path))
          || (revision === review.mergeBase && files.some(file => file.previous === path));
      }
      const detail = await detailAt(revision);
      if (!detail?.startsWith(`details/${revision}-`)) return false;
      const asset = await decode(detail).catch(async () => {
        // Existing exports bring their original viewer and can still serve local sources.
        const bytes = await file(detail);
        if (!bytes) return undefined;
        const legacy = unpackJson(JSON.parse(bytes.toString('utf8')) as unknown);
        return isRecord(legacy) && legacy.schema === 'urn:repometry:schema:viewer-inspection:1' ? legacy : undefined;
      });
      if (!asset || asset.sha !== revision || !isRecord(asset.inspection)) return false;
      const { metrics, findings, diagnostics } = asset.inspection;
      return (isRecord(metrics) && listsPath(metrics.files, path)) || listsPath(findings, path) || listsPath(diagnostics, path);
    });
  }, cleanup);
}

function listsPath(rows: unknown, path: string): boolean {
  return Array.isArray(rows) && rows.some(row => isRecord(row) && row.path === path);
}

function missing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}
