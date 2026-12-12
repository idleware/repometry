import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';
import { objectPath } from '@repometry/report/internal/json/store/report-tree.js';
import { reportSchema } from '@repometry/report/internal/json/validation/report.js';
import type { Report } from '@repometry/report/internal/json/validation/report.js';
import { clearCaches } from '../../main/ts/api/cache/root.js';
import { exportSite } from '@repometry/report/internal/html/site/export-site.js';
import { inspectionPageRoute } from '@repometry/report/internal/json/wire/inspection-pages.js';

function inspection(number: number, path: string): Report {
  return {
    schema: reportSchema,
    subject: { kind: 'commit', id: number.toString(16).padStart(40, '0') },
    generatedAt: new Date(Date.UTC(2026, 0, number)).toISOString(),
    appliedConfig: { profile: 'fixture' },
    definitions: { [definitions.lines]: 'Physical lines' },
    status: 'complete',
    scope: { files: 1, parsed: 1 },
    measurements: [{ definition: definitions.lines, target: 'file', path, value: number }],
    diagnostics: [],
  };
}

async function files(directory: string): Promise<Map<string, Buffer>> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return new Map(await Promise.all(entries.filter(entry => entry.isFile()).map(async entry => {
    const file = join(entry.parentPath, entry.name);
    return [relative(directory, file), await readFile(file)] as const;
  })));
}

test('reuses verified HTML projections and repairs a disposable cache', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-incremental-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let decoded = 0;
  class Store extends LocalReportStore {
    override exportReader() {
      const session = super.exportReader();
      return { ...session, async open(subject: Report['subject']) {
        const source = await session.open(subject);
        return { ...source, async read() {
          decoded++;
          return source.read();
        } };
      } };
    }
  }
  const data = join(directory, 'store');
  const store = new Store(data);
  const cache = join(directory, 'cache');
  const current = join(directory, 'current');
  const warm = join(directory, 'warm');
  const cold = join(directory, 'cold');
  await store.save(inspection(1, 'z/last.js'));
  await exportSite(store, current, { cache, title: 'Same' });
  assert.equal(decoded, 1);
  const original = await files(current);
  await exportSite(store, current, { cache, title: 'Same' });
  assert.deepEqual(await files(current), original);
  assert.equal(decoded, 1);
  const page = [...original.keys()].find(name => inspectionPageRoute.test(name))!;
  await writeFile(join(current, page), 'corrupt published page');
  await exportSite(store, current, { cache, title: 'Same' });
  assert.deepEqual(await files(current), original);
  assert.equal(decoded, 1);

  await store.save(inspection(2, 'a/first.js'));
  await exportSite(store, warm, { cache, title: 'Same' });
  assert.equal(decoded, 2);
  await exportSite(store, cold, { title: 'Same' });
  assert.deepEqual(await files(warm), await files(cold));

  const blockRoot = join(cache, 'html-projections');
  const cacheFiles = [...(await files(blockRoot)).keys()].filter(name => name.includes('/blocks/'));
  assert.ok(cacheFiles.length);
  for (const path of cacheFiles) await writeFile(join(blockRoot, path), 'corrupt projection block');
  await exportSite(store, join(directory, 'repaired'), { cache, title: 'Same' });
  assert.deepEqual(await files(join(directory, 'repaired')), await files(cold));

  const object = (await store.objects.ids())[0]!;
  const path = join(data, objectPath(object));
  const healthy = await readFile(path);
  await writeFile(path, 'corrupt store object');
  await assert.rejects(exportSite(store, warm, { cache, title: 'Same' }), /Report object .* is corrupt/);
  await writeFile(path, healthy);
  await clearCaches(cache);
  assert.ok(!(await readdir(cache)).includes('html-projections'));
  await exportSite(store, join(directory, 'cleared'), { cache, title: 'Same' });
  assert.deepEqual(await files(join(directory, 'cleared')), await files(cold));
});
