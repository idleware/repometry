import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { deserialize, serialize } from 'node:v8';
import { gzip as zip, gunzip as unzip } from 'node:zlib';
import { comparePaths, digest } from '@repometry/core/internal/model/snapshot.js';
import type { LanguageLookup } from '@repometry/core/internal/model/language.js';
import type { Subject } from '@repometry/core/internal/model/snapshot.js';
import { projectCommitSummary } from '@repometry/report/internal/json/projections/commit-summary.js';
import { inspectionAsset } from '@repometry/report/internal/json/projections/inspection-details.js';
import type { InspectionOptions } from '@repometry/report/internal/json/projections/inspection-details.js';
import { metricProjection } from '@repometry/report/internal/json/projections/metric-values.js';
import type { ExportReportReader, ReportReader } from '@repometry/report/internal/json/validation/report.js';
import { inspectionRecords, isInspectionPathKey, isInspectionRecord } from '@repometry/report/internal/json/wire/inspection-records.js';
import type { InspectionRecords } from '@repometry/report/internal/json/wire/inspection-records.js';
import type { CommitSummary } from '@repometry/report/internal/json/wire/summary-model.js';
import { projectionCacheDirectory } from '@repometry/core/internal/model/cache-root.js';
import { dependencyAssetRoute, loadDependencyAsset } from './dependency-assets.js';
import type { InspectionAsset } from '@repometry/report/internal/json/wire/inspection-details-model.js';
import { mapInspectionRow, pathLookup, projectPaths } from './projection-paths.js';
import type { ProjectedPaths } from './projection-paths.js';

const gzip = promisify(zip);
const gunzip = promisify(unzip);
const entryLimit = 64 * 1024 * 1024;

interface LanguageInput {
  readonly kind: 'id' | 'syntax';
  readonly key: string;
  readonly text: string | undefined;
}

interface Projection {
  readonly row: CommitSummary;
  readonly paths: ProjectedPaths;
  readonly dependencies: ReadonlyMap<string, Buffer> | undefined;
}

interface RecordBlock {
  readonly id: string;
  readonly positions: readonly number[];
}

interface CacheEntry extends Projection {
  readonly base: InspectionRecords;
  readonly blocks: readonly RecordBlock[];
  readonly objects: readonly string[];
  readonly languages: readonly LanguageInput[];
}

export type LoadProjection = (paths: ProjectedPaths, bytes?: Buffer) => Promise<InspectionRecords>;

interface PreparedProjection extends Projection {
  readonly contents: string;
  readonly signature?: string;
  readonly bytes?: Buffer;
  readonly load: LoadProjection;
}

interface UncachedProjection {
  readonly asset: InspectionAsset;
  readonly dependencies: Projection['dependencies'];
  readonly objects: CacheEntry['objects'] | undefined;
  readonly languages: CacheEntry['languages'];
}

const roots = [
  new URL('../../../', import.meta.url),
  new URL('../../', import.meta.resolve('@repometry/report/internal/json/validation/report.js')),
  new URL('../', import.meta.resolve('@repometry/core/internal/model/snapshot.js')),
  new URL('.', import.meta.resolve('@repometry/report/internal/schemas/report-v2.schema.json')),
];

let build: Promise<string> | undefined;

async function buildIdentity(): Promise<string> {
  const hash = createHash('sha256');
  hash.update(JSON.stringify(['html-projection:3', process.versions.node, process.versions.zlib]));
  for (const root of roots) {
    const directory = fileURLToPath(root);
    const entries = await readdir(directory, { recursive: true, withFileTypes: true });
    const files = entries.filter(entry => entry.isFile() && /\.(?:js|json)$/.test(entry.name))
      .map(entry => join(entry.parentPath, entry.name)).sort(comparePaths);
    for (const file of files) {
      hash.update(JSON.stringify([relative(directory, file), digest(await readFile(file))]));
    }
  }
  return hash.digest('hex');
}

export async function projectionCache(root: string, options: InspectionOptions): Promise<string | undefined> {
  try {
    const version = await (build ??= buildIdentity());
    return join(root, projectionCacheDirectory, digest(JSON.stringify([version, options.components, options.languages?.catalog])));
  } catch {
    // A custom installation can still export when its build inputs cannot be fingerprinted.
    return undefined;
  }
}

async function readFrame(path: string): Promise<Buffer | undefined> {
  try {
    const stats = await lstat(path);
    if (!stats.isFile() || stats.size <= 64 || stats.size > entryLimit) return undefined;
    const frame = await readFile(path);
    const bytes = frame.subarray(64);
    if (frame.toString('ascii', 0, 64) !== digest(bytes)) return undefined;
    return await gunzip(bytes, { maxOutputLength: entryLimit });
  } catch {
    return undefined;
  }
}

async function saveFrame(path: string, frame: Buffer): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    if (frame.length > entryLimit) return;
    const bytes = await gzip(frame, { level: 1 });
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(temporary, Buffer.concat([Buffer.from(digest(bytes)), bytes]), { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } catch {
    // The cache is disposable. Storage errors must not break report generation.
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

/** Path rows without cross-row references keep the same cached bytes when the local index changes. */
export class ProjectionBlocks {
  private readonly slots = new Map<string, number>();
  private readonly written = new Set<string>();
  private readonly damaged = new Set<string>();
  private readonly loaded = new Map<string, { rows: readonly unknown[]; size: number }>();
  private loadedBytes = 0;

  constructor(private readonly root: string) {}

  async write(paths: ProjectedPaths, records: InspectionRecords): Promise<Pick<CacheEntry, 'base' | 'blocks'>> {
    const base: Record<string, unknown> = {};
    const buckets = new Map<number, { positions: number[]; rows: unknown[] }>();
    for (const [key, value] of Object.entries(records)) {
      const position = Number(key);
      if (!isInspectionPathKey(key) || position < 0 || !isInspectionRecord(value)) {
        base[key] = value;
        continue;
      }
      const [path] = paths[position]!;
      let slot = this.slots.get(path);
      if (slot === undefined) {
        slot = parseInt(digest(path).slice(0, 2), 16) % 64;
        this.slots.set(path, slot);
      }
      const bucket = buckets.get(slot) ?? { positions: [], rows: [] };
      bucket.positions.push(position);
      bucket.rows.push(mapInspectionRow(value, id => id === -1 ? id : paths[id as number]![0]));
      buckets.set(slot, bucket);
    }
    const blocks: RecordBlock[] = [];
    const groups = [...buckets.values()];
    // Compression and temporary writes can overlap while only one small group of buffers stays live.
    for (let start = 0; start < groups.length; start += 8) {
      blocks.push(...await Promise.all(groups.slice(start, start + 8).map(async ({ positions, rows }) => {
        const bytes = serialize(rows);
        const id = digest(bytes);
        if (!this.written.has(id)) {
          this.written.add(id);
          const path = this.path(id);
          if (this.damaged.delete(id) || !await lstat(path).then(stats => stats.isFile(), () => false)) await saveFrame(path, bytes);
        }
        return { id, positions };
      })));
    }
    return { base, blocks };
  }

  async read(entry: Pick<CacheEntry, 'base' | 'blocks' | 'paths'>): Promise<InspectionRecords | undefined> {
    const records = { ...entry.base };
    let files: Map<string, number> | undefined;
    function localId(value: number | string): number {
      if (value === -1) return value;
      if (files === undefined) {
        files = new Map();
        entry.paths.forEach(([path, directory], index) => {
          if (!directory) files!.set(path, index);
        });
      }
      const found = files.get(value as string);
      if (found === undefined) throw new Error('Undefined path in cached inspection');
      return found;
    }
    for (const { id, positions } of entry.blocks) {
      if (!/^[a-f0-9]{64}$/.test(id)) return undefined;
      let block = this.loaded.get(id);
      if (block === undefined) {
        const bytes = await readFrame(this.path(id));
        const rows: unknown = bytes !== undefined && digest(bytes) === id ? deserialize(bytes) : undefined;
        if (bytes === undefined || !Array.isArray(rows) || rows.length !== positions.length) {
          this.written.delete(id);
          this.damaged.add(id);
          return undefined;
        }
        block = { rows, size: bytes.length };
        this.loaded.set(id, block);
        this.loadedBytes += block.size;
        for (const [oldest, cached] of this.loaded) {
          if (this.loadedBytes <= 16 * 1024 * 1024) break;
          this.loaded.delete(oldest);
          this.loadedBytes -= cached.size;
        }
      }
      if (block.rows.length !== positions.length) return undefined;
      for (let i = 0; i < positions.length; i++) {
        const row = block.rows[i];
        if (!isInspectionRecord(row)) return undefined;
        records[positions[i]!] = mapInspectionRow(row, localId);
      }
    }
    return records;
  }

  private path(id: string): string {
    return join(this.root, 'blocks', id.slice(0, 2), id + '.gz');
  }
}

function lookup(languages: LanguageLookup, kind: LanguageInput['kind'], key: string) {
  return kind === 'id' ? languages.id(key) : languages.syntax?.(key);
}

function trackedLanguages(languages: LanguageLookup | undefined, inputs: Map<string, LanguageInput>): LanguageLookup | undefined {
  if (!languages) return undefined;
  function track<K extends LanguageInput['kind']>(kind: K, key: string) {
    const value = kind === 'id' ? languages!.id(key) : languages!.syntax?.(key);
    inputs.set(kind + key, { kind, key, text: JSON.stringify(value) });
    return value;
  }
  return {
    catalog: languages.catalog,
    id: key => track('id', key) as string,
    ...(languages.syntax === undefined ? {} : { syntax: key => track('syntax', key) as ReturnType<NonNullable<LanguageLookup['syntax']>> }),
  };
}

function cachedProjection(frame: Buffer | undefined, subject: Subject, languages: LanguageLookup | undefined): CacheEntry | undefined {
  if (!frame) return undefined;
  try {
    const saved = deserialize(frame) as CacheEntry;
    if (saved?.row?.sha !== subject.id || !Array.isArray(saved.paths) || !Array.isArray(saved.blocks)
      || !Array.isArray(saved.objects) || !Array.isArray(saved.languages)
      || !saved.languages.every(({ kind, key, text }) => languages !== undefined && JSON.stringify(lookup(languages, kind, key)) === text)) return undefined;
    if (saved.dependencies !== undefined && (!(saved.dependencies instanceof Map) || [...saved.dependencies].some(([name, bytes]) =>
      !dependencyAssetRoute.test(name) || !Buffer.isBuffer(bytes) || name.slice(13, -4) !== digest(bytes)))) return undefined;
    return saved;
  } catch {
    return undefined;
  }
}

export async function prepareProjection(session: ExportReportReader, subject: Subject, options: InspectionOptions,
  cache: string, blocks: ProjectionBlocks, readAdvisory: ReportReader['readAdvisory']): Promise<PreparedProjection> {
  const source = await session.open(subject);
  const { contents } = source;
  const path = join(cache, 'inspections', contents.slice(0, 2), contents + '.gz');
  const saved = cachedProjection(await readFrame(path), subject, options.languages);
  if (saved !== undefined) {
    await session.verifyObjects(saved.objects);
    const { row, paths, dependencies, base, blocks: entries } = saved;
    return { row, paths, dependencies, contents, signature: digest(JSON.stringify(saved.languages)), load: async localPaths => {
      const known = await blocks.read({ base, blocks: entries, paths: localPaths }).catch(() => undefined);
      if (known !== undefined) return known;
      // Cache clear, a short write or a damaged block can race an export. Reproject from this exact inspection.
      const { payload } = await project();
      return materialize(row, localPaths, payload);
    } };
  }
  const { row, payload } = await project();
  const paths = projectPaths(payload.asset.inspection);
  const signature = payload.objects === undefined ? undefined : digest(JSON.stringify(payload.languages));
  return { row, paths, dependencies: payload.dependencies, contents, signature, bytes: serialize(payload),
    load: (localPaths, bytes) => materialize(row, localPaths, deserialize(bytes!) as UncachedProjection) };

  async function materialize(row: CommitSummary, paths: ProjectedPaths, { asset, dependencies, objects, languages }: UncachedProjection) {
    const records = inspectionRecords(asset, pathLookup(paths));
    if (objects !== undefined) {
      const packed = await blocks.write(paths, records);
      await saveFrame(path, serialize({ row, paths, dependencies, ...packed, objects, languages } satisfies CacheEntry));
    }
    return records;
  }

  async function project() {
    const { report, revision, objects } = await source.read();
    let externalAdvisory = false;
    const dependencies = await loadDependencyAsset(report, id => {
      externalAdvisory = true;
      return readAdvisory?.(id) ?? Promise.resolve(undefined);
    });
    const metrics = metricProjection(report);
    const inputs = new Map<string, LanguageInput>();
    const asset = inspectionAsset(report, { ...options, languages: trackedLanguages(options.languages, inputs) }, dependencies?.path, metrics);
    const payload: UncachedProjection = { asset, dependencies: dependencies?.files, objects: externalAdvisory ? undefined : objects,
      languages: [...inputs.values()] };
    return { row: projectCommitSummary(report, revision, metrics), payload };
  }
}

/** A receipt lets a verified, unchanged output directory skip rebuilding the same pages. */
export class ExportReceipt {
  private readonly path: string;

  constructor(cache: string, private readonly destination: string, private readonly inputs: string) {
    this.path = join(cache, 'exports', digest(destination) + '.gz');
  }

  async current(files: ReadonlySet<string>): Promise<boolean> {
    const frame = await readFrame(this.path);
    if (!frame) return false;
    try {
      const receipt = deserialize(frame) as { inputs: string; files: Record<string, string> };
      if (receipt.inputs !== this.inputs || Object.keys(receipt.files).length !== files.size) return false;
      for (const [file, hash] of await this.hashes(files)) {
        if (!Object.hasOwn(receipt.files, file) || receipt.files[file] !== hash) return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  async record(files: ReadonlySet<string>): Promise<void> {
    const hashes = await this.hashes(files).catch(() => undefined);
    if (hashes !== undefined) await saveFrame(this.path, serialize({ inputs: this.inputs, files: Object.fromEntries(hashes) }));
  }

  private async hashes(files: ReadonlySet<string>): Promise<[string, string][]> {
    const names = [...files];
    const hashes: [string, string][] = [];
    for (let start = 0; start < names.length; start += 24) {
      hashes.push(...await Promise.all(names.slice(start, start + 24).map(async (name): Promise<[string, string]> =>
        [name, digest(await readFile(join(this.destination, name)))])));
    }
    return hashes;
  }
}
