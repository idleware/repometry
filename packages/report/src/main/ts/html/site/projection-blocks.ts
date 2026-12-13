import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { digest } from '@repometry/core/internal/model/snapshot.js';
import { isInspectionPathKey, isInspectionRecord, type InspectionRecords } from '../../json/wire/inspection-records.js';
import { readFrame, saveFrame } from './projection-cache-file.js';
import { mapInspectionRow, type ProjectedPaths } from './projection-paths.js';

interface RecordBlock {
  readonly id: string;
  readonly positions: readonly number[];
}

export interface ProjectionBlockRows {
  readonly base: InspectionRecords;
  readonly blocks: readonly RecordBlock[];
}

/** Path rows without cross-row references keep the same cached bytes when the local index changes. */
export class ProjectionBlocks {
  private readonly slots = new Map<string, number>();
  private readonly written = new Set<string>();
  private readonly damaged = new Set<string>();
  private readonly loaded = new Map<string, { rows: readonly unknown[]; size: number }>();
  private loadedBytes = 0;

  constructor(private readonly root: string) {}

  async write(paths: ProjectedPaths, records: InspectionRecords): Promise<ProjectionBlockRows> {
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

  async read(entry: ProjectionBlockRows & { readonly paths: ProjectedPaths }): Promise<InspectionRecords | undefined> {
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
      if (block === undefined) block = this.cacheBlock(id, await readFrame(this.path(id)), positions.length);
      if (block === undefined || block.rows.length !== positions.length) return undefined;
      for (let i = 0; i < positions.length; i++) {
        const row = block.rows[i];
        if (!isInspectionRecord(row)) return undefined;
        records[positions[i]!] = mapInspectionRow(row, localId);
      }
    }
    return records;
  }

  private cacheBlock(id: string, bytes: Buffer | undefined, rowCount: number) {
    const rows: unknown = bytes !== undefined && digest(bytes) === id ? deserialize(bytes) : undefined;
    if (bytes === undefined || !Array.isArray(rows) || rows.length !== rowCount) {
      this.written.delete(id);
      this.damaged.add(id);
      return undefined;
    }
    const block = { rows, size: bytes.length };
    this.loaded.set(id, block);
    this.loadedBytes += block.size;
    for (const [oldest, cached] of this.loaded) {
      if (this.loadedBytes <= 16 * 1024 * 1024) break;
      this.loaded.delete(oldest);
      this.loadedBytes -= cached.size;
    }
    return block;
  }

  private path(id: string): string {
    return join(this.root, 'blocks', id.slice(0, 2), id + '.gz');
  }
}
