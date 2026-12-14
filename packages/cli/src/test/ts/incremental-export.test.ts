import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';
import { objectPath } from '@repometry/report/internal/json/store/report-tree.js';
import { reportSchema } from '@repometry/report/internal/json/validation/report.js';
import { licenseDependencyInventory } from '@repometry/core/internal/model/license-evidence.js';
import { dependencyAdvisories } from '@repometry/core/internal/model/dependency-advisory.js';
import type { Report } from '@repometry/report/internal/json/validation/report.js';
import { readFrame, saveFrame } from '@repometry/report/internal/html/site/projection-cache-file.js';
import { digest } from '@repometry/core/internal/model/snapshot.js';
import { deserialize, serialize } from 'node:v8';
import { writeLocalAdvisory } from '@repometry/report/internal/json/store/advisory-files.js';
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

/** An inspection whose findings alternate between two files and point at a third, so its path rows refer to one another. */
function reviewed(number: number): Report {
  const finding = (path: string, message: string) => ({ tool: 'lint', rule: 'sample', category: 'structure', level: 'low',
    message, path, line: 1, endLine: 1 }) as const;
  return {
    ...inspection(number, 'src/a.js'), scope: { files: 3, parsed: 3 },
    measurements: ['src/a.js', 'src/b.js', 'docs/c.js'].map(path => ({ definition: definitions.lines, target: 'file', path, value: number })),
    findings: [finding('src/a.js', 'first'), { ...finding('src/b.js', 'second'), related: [{ path: 'docs/c.js', line: 2, endLine: 3 }] },
      finding('src/a.js', 'third')],
  };
}

test('a cached projection whose rows refer to other paths exports the same bytes as one built from the store, also from damaged blocks', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-incremental-links-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new LocalReportStore(join(directory, 'store'));
  const cache = join(directory, 'cache');
  await store.save(reviewed(1));
  await store.save(reviewed(2));
  await exportSite(store, join(directory, 'cold'), { title: 'Same' });
  await exportSite(store, join(directory, 'first'), { cache, title: 'Same' });
  await exportSite(store, join(directory, 'warm'), { cache, title: 'Same' });
  const cold = await files(join(directory, 'cold'));
  assert.deepEqual(await files(join(directory, 'first')), cold);
  assert.deepEqual(await files(join(directory, 'warm')), cold);
  const root = join(cache, 'html-projections');
  const blocks = [...(await files(root)).keys()].filter(name => name.includes('/blocks/'));
  assert.ok(blocks.length);
  for (const path of blocks) await writeFile(join(root, path), 'damaged');
  await exportSite(store, join(directory, 'repaired'), { cache, title: 'Same' });
  assert.deepEqual(await files(join(directory, 'repaired')), cold);
  // Whatever a run leaves damaged heals on later runs, and every run publishes the same bytes.
  const damaged = async () => (await Promise.all(blocks.map(async path => (await readFile(join(root, path))).toString() === 'damaged'))).filter(Boolean).length;
  for (let run = 0; run < blocks.length && await damaged(); run++) {
    await exportSite(store, join(directory, `reread-${run}`), { cache, title: 'Same' });
    assert.deepEqual(await files(join(directory, `reread-${run}`)), cold);
  }
  assert.equal(await damaged(), 0);
});

for (const cache of [false, true]) {
  test(`an inspection whose report is not published yet is left out of the export ${cache ? 'with' : 'without'} a projection cache`, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'repometry-unpublished-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const store = new LocalReportStore(join(directory, 'store'));
    await store.save(inspection(1, 'a.js'));
    await store.save(inspection(2, 'b.js'));
    const options = { title: 'Same', ...cache ? { cache: join(directory, 'cache') } : {} };
    await exportSite(store, join(directory, 'complete'), options);
    // A writer has made the folder of the next commit but not yet published its report.
    await mkdir(join(directory, 'store', 'commits', 'f'.repeat(40)));
    await exportSite(store, join(directory, 'pending'), options);
    assert.deepEqual(await files(join(directory, 'pending')), await files(join(directory, 'complete')));
  });
}

test('a verified, unchanged export fails when a report is replaced after its projection was read, and publishes nothing', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-replaced-'));
  const scratch = join(directory, 'tmp');
  await mkdir(scratch);
  const temporary = process.env.TMPDIR;
  process.env.TMPDIR = scratch;
  t.after(async () => {
    if (temporary === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = temporary;
    await rm(directory, { recursive: true, force: true });
  });
  const store = new LocalReportStore(join(directory, 'store'));
  const options = { cache: join(directory, 'cache'), title: 'Same' };
  const destination = join(directory, 'html');
  await store.save(inspection(1, 'a.js'));
  await exportSite(store, destination, options);
  const published = await files(destination);
  const replaced = { ...inspection(1, 'a.js'), generatedAt: '2027-01-01T00:00:00.000Z' };
  await assert.rejects(exportSite(store, destination, { ...options, async readCommitMetadata() {
    await store.save(replaced);
    return new Map();
  } }), new RegExp(`Inspection changed during export: ${replaced.subject.id}. Retry the export.`));
  assert.deepEqual(await files(destination), published);
  assert.deepEqual(await readdir(scratch), [], 'the staging directory is removed');
  // The retry sees the new report and publishes it.
  await exportSite(store, destination, options);
  assert.notDeepEqual(await files(destination), published);
});

test('projections too large to keep in memory are spooled to disk, and read back from the cache, with the bytes of ones kept in memory', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-spool-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new LocalReportStore(join(directory, 'store'));
  // One finding over the 16 MiB a cached export keeps in memory, and a small inspection beside it.
  const big = { ...inspection(1, 'a.js'), findings: [{ tool: 'lint', rule: 'sample', category: 'structure', level: 'low',
    message: 'x'.repeat(17 * 1024 * 1024), path: 'a.js', line: 1, endLine: 1 }] } as const;
  await store.save(big);
  await store.save(inspection(2, 'b.js'));
  await exportSite(store, join(directory, 'memory'), { title: 'Same' });
  await exportSite(store, join(directory, 'spooled'), { cache: join(directory, 'cache'), title: 'Same' });
  assert.deepEqual(await files(join(directory, 'spooled')), await files(join(directory, 'memory')));
  // Read back from the cache, the oversize block is not kept past its use, and the bytes are still the same.
  await exportSite(store, join(directory, 'warm'), { cache: join(directory, 'cache'), title: 'Same' });
  assert.deepEqual(await files(join(directory, 'warm')), await files(join(directory, 'memory')));
});

/** An inspection of one locked package, with no advisory check. */
function locked(): Report {
  const package_ = { name: 'public-fixture', id: '1', version: '1.0.0', license: 'MIT', groups: [], line: 1, endLine: 1 };
  const source = { path: 'package-lock.json', packages: [package_], groups: [], licenseKinds: { osi: 1, other: 0, unknown: 0 },
    lockfile: { format: 'npm', ecosystem: 'npm', roots: [], edges: [], losses: [] } };
  return { ...inspection(1, 'a.js'), pluginData: { metrics: [], measured: [], rules: [],
    products: { [licenseDependencyInventory]: [{ operation: 'license/inventory', value: [source] as never }] } } };
}

/** An inspection of one locked package that links an advisory whose record lives only in the store's advisories folder. */
function advised(): Report {
  const base = locked();
  const products = { ...base.pluginData!.products, [dependencyAdvisories.id]: [{ operation: 'advisories', value: {
    source: 'osv.dev', unchecked: 0, state: 'checked', checkedAt: '2026-01-01T00:00:00.000Z',
    links: [{ source: 0, package: '1', ids: ['OSV-testing'] }] } as never }] };
  return { ...base, pluginData: { ...base.pluginData!, products } };
}

const advisory = (summary: string, modified: string) => ({ id: 'OSV-testing', aliases: [], modified, summary, level: 'medium' as const,
  reference: 'https://osv.dev/OSV-testing', affected: [{ purl: 'pkg:npm/public-fixture', fixed: ['2.0.0'] }] });

test('an advisory record that changes in the store is never served from a cached projection', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-advisory-cache-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const data = join(directory, 'store');
  const store = new LocalReportStore(data);
  const cache = join(directory, 'cache');
  const exported = async (name: string, withCache = true) => {
    await exportSite(store, join(directory, name), { title: 'Same', ...withCache ? { cache } : {} });
    return files(join(directory, name));
  };
  const mentions = (output: Map<string, Buffer>, text: string) => [...output].some(([name, bytes]) => name.startsWith('dependencies/') && bytes.includes(text));
  await store.save(advised());
  await writeLocalAdvisory(data, advisory('Before the update', '2026-01-01T00:00:00.000Z'));
  const before = await exported('before');
  assert.ok(mentions(before, 'Before the update'));
  assert.deepEqual(await exported('again'), before);
  // A projection that read a record from outside the report is not kept, so it cannot go stale.
  assert.deepEqual([...(await files(join(cache, 'html-projections')).catch(() => new Map())).keys()].filter(name => name.includes('/inspections/')), []);
  await writeLocalAdvisory(data, advisory('After the update', '2026-02-01T00:00:00.000Z'));
  const after = await exported('after');
  assert.ok(mentions(after, 'After the update'));
  assert.ok(!mentions(after, 'Before the update'));
  assert.deepEqual(after, await exported('uncached', false));
  // A link whose record is gone fails the export by name instead of publishing a page without it.
  await rm(join(data, 'advisories', 'OSV-testing.json'));
  await assert.rejects(exportSite(store, join(directory, 'missing'), { title: 'Same', cache }), /Missing advisory record OSV-testing/);
});

type Entry = { row: { sha: string }; dependencies?: Map<string, Buffer>; paths: unknown; languages: unknown };
const tampering: readonly (readonly [string, (entry: Entry) => Buffer])[] = [
  ['a frame that is not a saved projection', () => Buffer.from('not a v8 stream')],
  ['an entry of another inspection', entry => serialize({ ...entry, row: { ...entry.row, sha: 'f'.repeat(40) } })],
  ['an entry without its path list', entry => serialize({ ...entry, paths: undefined })],
  ['an entry whose dependency bytes no longer match their name',
    entry => serialize({ ...entry, dependencies: new Map([...entry.dependencies!].map(([name]) => [name, Buffer.from('tampered')])) })],
  ['an entry whose dependency file is named like nothing the export writes',
    entry => serialize({ ...entry, dependencies: new Map([...entry.dependencies!].map(([, bytes]) => ['dependencies/x.tsv', bytes])) })],
];

for (const [name, tamper] of tampering) {
  test(`${name} in a valid cache frame is rebuilt from the store and replaced`, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'repometry-cache-entry-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const store = new LocalReportStore(join(directory, 'store'));
    const cache = join(directory, 'cache');
    await store.save(locked());
    await exportSite(store, join(directory, 'cold'), { title: 'Same' });
    await exportSite(store, join(directory, 'warm'), { cache, title: 'Same' });
    const cold = await files(join(directory, 'cold'));
    const root = join(cache, 'html-projections');
    const entries = [...(await files(root)).keys()].filter(path => path.includes('/inspections/')).map(path => join(root, path));
    assert.equal(entries.length, 1);
    const healthy = deserialize((await readFrame(entries[0]!))!) as Entry;
    assert.ok(healthy.dependencies?.size);
    // The frame itself is intact: only what it holds is wrong, so only the entry's own checks can catch it.
    await saveFrame(entries[0]!, tamper(healthy));
    await exportSite(store, join(directory, 'again'), { cache, title: 'Same' });
    assert.deepEqual(await files(join(directory, 'again')), cold);
    const rebuilt = deserialize((await readFrame(entries[0]!))!) as Entry;
    assert.equal(rebuilt.row.sha, healthy.row.sha);
    for (const [path, bytes] of rebuilt.dependencies!) assert.equal(path, `dependencies/${digest(bytes)}.tsv`);
  });
}

for (const [name, receipt] of [['one that is not a saved receipt', () => Buffer.from('not a v8 stream')],
  ['one without its file list', () => serialize({ inputs: 'x' })]] as const) {
  test(`an export receipt that is ${name} does not vouch for the published files`, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'repometry-receipt-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const store = new LocalReportStore(join(directory, 'store'));
    const options = { cache: join(directory, 'cache'), title: 'Same' };
    const destination = join(directory, 'html');
    await store.save(inspection(1, 'a.js'));
    await exportSite(store, destination, options);
    const published = await files(destination);
    const root = join(options.cache, 'html-projections');
    const receipts = [...(await files(root)).keys()].filter(path => path.includes('/exports/'));
    assert.equal(receipts.length, 1);
    await saveFrame(join(root, receipts[0]!), receipt());
    await writeFile(join(destination, 'index.html'), 'edited');
    await exportSite(store, destination, options);
    assert.deepEqual(await files(destination), published);
    // The export wrote a receipt of its own again, so an unchanged destination is accepted without a rebuild.
    const current = deserialize((await readFrame(join(root, receipts[0]!)))!) as { files: Record<string, string> };
    assert.equal(current.files['index.html'], digest(published.get('index.html')!));
  });
}

test('a reader that lists subjects without a local export session skips one whose report is not published and fails on any other error', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-subjects-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new LocalReportStore(join(directory, 'store'));
  await store.save(inspection(1, 'a.js'));
  await store.save(inspection(2, 'b.js'));
  const reader = { list: () => store.list(), read: (subject: Report['subject']) => store.read(subject), subjects: () => store.subjects() };
  await exportSite(reader, join(directory, 'complete'), { title: 'Same' });
  await mkdir(join(directory, 'store', 'commits', 'f'.repeat(40)));
  await exportSite(reader, join(directory, 'pending'), { title: 'Same' });
  assert.deepEqual(await files(join(directory, 'pending')), await files(join(directory, 'complete')));
  const broken = { ...reader, async read(subject: Report['subject']): Promise<Report> {
    if (subject.id === 'f'.repeat(40)) throw Object.assign(new Error('Disk failure'), { code: 'EIO' });
    return store.read(subject);
  } };
  await assert.rejects(exportSite(broken, join(directory, 'failed'), { title: 'Same' }), /Disk failure/);
  await assert.rejects(lstat(join(directory, 'failed', 'summary.json')), { code: 'ENOENT' });
});

test('a repeated export leaves its published history blocks in place and replaces one that no longer matches', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-history-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  // Two thousand commits make one history block of a thousand next to the thousand most recent.
  const reports = Array.from({ length: 2000 }, (_, index) => inspection(index + 1, 'a.js'));
  const reader = { list: async () => reports, read: async (subject: Report['subject']) => reports.find(item => item.subject.id === subject.id)! };
  const destination = join(directory, 'html');
  await exportSite(reader, destination, { title: 'Same' });
  const published = await files(destination);
  const [block] = [...published.keys()].filter(name => name.startsWith('history/'));
  assert.ok(block);
  const before = await lstat(join(destination, block));
  await exportSite(reader, destination, { title: 'Same' });
  const after = await lstat(join(destination, block));
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeMs, before.mtimeMs);
  await writeFile(join(destination, block), 'damaged');
  await exportSite(reader, destination, { title: 'Same' });
  assert.deepEqual(await files(destination), published);
});

test('a language lookup that fails inside a parallel export fails the export with its message and publishes nothing', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-parallel-failure-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new LocalReportStore(join(directory, 'store'));
  for (let number = 1; number <= 100; number++) await store.save(inspection(number, 'src/a.js'), { deferSummary: true });
  const destination = join(directory, 'html');
  const languages = { catalog: [{ id: 'javascript', label: 'JavaScript' }], id: (path: string): string => { throw new Error(`No language for ${path}`); } };
  await assert.rejects(exportSite(store, destination, { parallel: true, languages }), { message: 'No language for src/a.js' });
  assert.deepEqual(await readdir(destination), []);
});
