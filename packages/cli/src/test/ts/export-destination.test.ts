import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import { exportSite } from '@repometry/report/internal/html/site/export-site.js';
import { LocalReportStore } from '@repometry/report/internal/json/store/local-store.js';
import { reportSchema } from '@repometry/report/internal/json/validation/report.js';

async function files(directory: string): Promise<Map<string, Buffer | null>> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return new Map(await Promise.all(entries.map(async entry => {
    const path = join(entry.parentPath, entry.name);
    return [relative(directory, path), entry.isFile() ? await readFile(path) : null] as const;
  })));
}

/** A store with one inspection, and a destination it has been exported to once. */
async function exported(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'repometry-destination-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new LocalReportStore(join(root, 'store'));
  await store.save({ schema: reportSchema, subject: { kind: 'commit', id: 'a'.repeat(40) }, generatedAt: '2026-01-01T00:00:00Z',
    appliedConfig: { profile: 'fixture' }, definitions: { [definitions.lines]: 'Physical lines' }, status: 'complete',
    scope: { files: 1, parsed: 1 }, diagnostics: [],
    measurements: [{ definition: definitions.lines, target: 'file', path: 'a.js', value: 1 }] });
  const destination = join(root, 'html');
  await exportSite(store, destination);
  const manifest = JSON.parse(await readFile(join(destination, 'export-files.json'), 'utf8')) as { schema: string; files: string[] };
  return { root, store, destination, manifest, published: await files(destination) };
}

const withFiles = (manifest: { schema: string; files: string[] }, change: (names: string[]) => string[]) =>
  JSON.stringify({ ...manifest, files: change([...manifest.files]) });

const hazards: readonly (readonly [string, (path: string, manifest: { schema: string; files: string[] }) => Promise<unknown>, string])[] = [
  ['a file list that names a file twice', (path, manifest) => writeFile(join(path, 'export-files.json'),
    withFiles(manifest, names => [...names, 'summary.json'])), 'Invalid viewer export file list'],
  ['a file list without the summary', (path, manifest) => writeFile(join(path, 'export-files.json'),
    withFiles(manifest, names => names.filter(name => name !== 'summary.json'))), 'Invalid viewer export file list'],
  ['a file list without the index page', (path, manifest) => writeFile(join(path, 'export-files.json'),
    withFiles(manifest, names => names.filter(name => name !== 'index.html'))), 'Invalid viewer export file list'],
  ['a file list that is not JSON', path => writeFile(join(path, 'export-files.json'), '{"schema":'), 'Invalid viewer export file list'],
  ['a file list of another schema', (path, manifest) => writeFile(join(path, 'export-files.json'),
    JSON.stringify({ ...manifest, schema: 'urn:other' })), 'Invalid viewer export file list'],
  ['a summary that is not JSON', path => writeFile(join(path, 'summary.json'), '{"commits":['),
    'Choose an empty viewer directory or an existing Repometry export'],
  ['a summary that is a folder', async path => {
    await rm(join(path, 'summary.json'));
    await mkdir(join(path, 'summary.json'));
  }, 'Choose an empty viewer directory or an existing Repometry export'],
  ['a file of its own in the destination', path => writeFile(join(path, 'private.json'), 'private'),
    'Use a dedicated viewer destination containing only Repometry export files'],
  ['a folder of its own in the destination', path => mkdir(join(path, 'notes')),
    'Use a dedicated viewer destination containing only Repometry export files'],
  ['a link in place of a listed file', async path => {
    await rm(join(path, 'viewer.js'));
    await symlink(join(path, 'index.html'), join(path, 'viewer.js'));
  }, 'Use a dedicated viewer destination containing only Repometry export files'],
  ['a file of its own among the details', path => writeFile(join(path, 'details', 'notes.txt'), 'private'),
    'The viewer details directory contains files outside the export'],
  ['a folder among the details', path => mkdir(join(path, 'details', 'nested')),
    'The viewer details directory contains files outside the export'],
  ['a detail file the file list does not own', path => writeFile(join(path, 'details', `${'a'.repeat(40)}-${'b'.repeat(64)}.json`), '{}'),
    'The viewer details directory contains files outside the export'],
];

for (const [name, damage, message] of hazards) {
  test(`an export refuses a destination with ${name} and changes nothing in it`, async t => {
    const { store, destination, manifest } = await exported(t);
    await damage(destination, manifest);
    const before = await files(destination);
    await assert.rejects(exportSite(store, destination), { message });
    assert.deepEqual(await files(destination), before);
  });
}

test('an export to a destination that is a file fails without creating anything', async t => {
  const { root, store } = await exported(t);
  const file = join(root, 'file');
  await writeFile(file, 'x');
  await assert.rejects(exportSite(store, file), error => error instanceof Error && 'code' in error && error.code === 'EEXIST');
  assert.equal(await readFile(file, 'utf8'), 'x');
  assert.deepEqual((await readdir(root)).sort(), ['file', 'html', 'store']);
});
