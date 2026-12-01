import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isRegistryDate, isRegistryRecord, registryRecordPath } from '@repometry/core/internal/model/dependency-registry.js';
import type { RegistryEcosystem, RegistryRecord } from '@repometry/core/internal/model/dependency-registry.js';
import { isRecord } from '@repometry/core/internal/model/plugin-data.js';

/** How long a registry's "not found" answer is trusted: a version may be published after its lockfile names it. */
export const notFoundLifetime = 24 * 60 * 60 * 1000;

export interface Key {
  readonly ecosystem: RegistryEcosystem;
  readonly name: string;
  readonly version: string;
}

export type Answer = { readonly record: RegistryRecord } | { readonly notFound: true };

/**
 * One small file per package version under the machine-wide cache. A published version's metadata does not change, so
 * a record never expires. Writes are atomic, so concurrent processes see a whole file or none; anything unreadable is a miss.
 */
export class MetadataCache {
  constructor(private readonly directory: string) {}

  async read(key: Key, now: number): Promise<Answer | undefined> {
    const path = this.path(key);
    if (path === undefined) return undefined;
    try {
      const value: unknown = JSON.parse(await readFile(path, 'utf8'));
      if (!isRecord(value) || value.ecosystem !== key.ecosystem || value.name !== key.name || value.version !== key.version) return undefined;
      if (value.notFound === true) {
        const age = isRegistryDate(value.fetchedAt) ? now - Date.parse(value.fetchedAt) : -1;
        return age >= 0 && age < notFoundLifetime ? { notFound: true } : undefined;
      }
      const { license, authors, publishedAt, fetchedAt } = value;
      const record = { ...key, ...license === undefined ? {} : { license }, ...authors === undefined ? {} : { authors },
        ...publishedAt === undefined ? {} : { publishedAt }, fetchedAt };
      return isRegistryRecord(record) ? { record } : undefined;
    } catch {
      return undefined;
    }
  }

  async write(value: RegistryRecord | (Key & { readonly fetchedAt: string; readonly notFound: true })): Promise<void> {
    const path = this.path(value);
    if (path === undefined) return;
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(temporary, JSON.stringify(value) + '\n', { flag: 'wx' });
      await rename(temporary, path);
    } catch {
      // The cache only saves requests. A run that cannot write it still has its answers.
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  private path({ ecosystem, name, version }: Key): string | undefined {
    const relative = registryRecordPath(ecosystem, name, version);
    return relative === undefined ? undefined : join(this.directory, relative);
  }
}
