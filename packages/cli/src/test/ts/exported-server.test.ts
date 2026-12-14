import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { exportSite } from '@repometry/report/internal/html/site/export-site.js';
import { readExportedSummary, serveExportedAssets, serveExportedSite } from '@repometry/report/internal/html/site/exported-server.js';
import { summaryBlockSize } from '@repometry/report/internal/json/wire/viewer-summary.js';
import type { ViewerSummary } from '@repometry/report/internal/json/wire/viewer-summary.js';
import { summarySchema } from '@repometry/report/internal/json/wire/summary-model.js';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import { reportSchema } from '@repometry/report/internal/json/validation/report.js';
import type { Report } from '@repometry/report/internal/json/validation/report.js';

const sha = '1'.repeat(40);
const report: Report = {
  schema: reportSchema, subject: { kind: 'commit', id: sha }, generatedAt: '2026-01-01T00:00:00.000Z', committedAt: '2026-01-01T00:00:00.000Z',
  appliedConfig: { profile: 'current' },
  definitions: { [definitions.lines]: 'Physical lines', [definitions.complexity]: 'Cyclomatic complexity' },
  status: 'complete', scope: { files: 1, parsed: 1 }, diagnostics: [], findings: [],
  measurements: [{ definition: definitions.lines, target: 'file', path: 'src/a.js', value: 3 },
    { definition: definitions.complexity, target: 'function', path: 'src/a.js', line: 1, name: 'first', value: 2 }],
};

async function temporary(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'repometry-exported-server-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function exported(t: TestContext, sources?: boolean) {
  const root = await temporary(t);
  const directory = join(root, 'html');
  await exportSite({ list: async () => [report], read: async () => report }, directory,
    sources ? { sources: { provider: 'local', url: './sources/{revision}/{path}' } } : {});
  return { root, directory };
}

/** A raw request: the path goes out as written, without the normalisation `fetch` applies to dot segments. */
function exchange(site: { url: string }, path: string, method = 'GET'): Promise<{ status: number | undefined; body: string }> {
  const { hostname, port } = new URL(site.url);
  return new Promise((resolve, reject) => {
    request({ hostname, port, path, method }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(chunk as Buffer));
      response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString() }));
    }).on('error', reject).end();
  });
}

test('an export is read only when its index and summary are plain files holding a valid summary', async t => {
  const { root, directory } = await exported(t);
  assert.ok(await readExportedSummary(directory));
  assert.equal(await readExportedSummary(join(root, 'absent')), undefined);
  const damaged = join(root, 'damaged');
  await mkdir(damaged);
  await writeFile(join(damaged, 'index.html'), '<html></html>');
  await writeFile(join(damaged, 'summary.json'), '{ not json');
  assert.equal(await readExportedSummary(damaged), undefined);
  await writeFile(join(damaged, 'summary.json'), '{"schema":"other"}');
  assert.equal(await readExportedSummary(damaged), undefined);
  await assert.rejects(serveExportedSite(damaged, 0), /No exported report at/);
});

test('an unreadable summary is an error rather than a missing export', async t => {
  if (process.getuid?.() === 0) return t.skip('root reads any file');
  const { directory } = await exported(t);
  await chmod(join(directory, 'summary.json'), 0);
  await assert.rejects(readExportedSummary(directory), { code: 'EACCES' });
});

test('the exported site serves its own files and nothing else in the directory', async t => {
  const { directory } = await exported(t);
  await writeFile(join(directory, 'secret.txt'), 'secret');
  await writeFile(join(directory, 'notes.md'), 'notes');
  await mkdir(join(directory, 'private'));
  await writeFile(join(directory, 'private', 'a.json'), '{}');
  const site = await serveExportedSite(directory, 0);
  t.after(site.close);
  for (const path of ['/', '/summary.json']) assert.equal((await exchange(site, path)).status, 200, path);
  for (const path of ['/secret.txt', '/notes.md', '/private/a.json', '/export-files.json', '/details', '/details/', '/history/x.json']) {
    assert.equal((await exchange(site, path)).status, 404, path);
  }
});

test('requests that climb out of the export or smuggle a separator are answered 404, not with a file', async t => {
  const { root, directory } = await exported(t);
  await writeFile(join(root, 'outside.html'), 'outside');
  await writeFile(join(directory, 'inside.html'), 'inside');
  const site = await serveExportedSite(directory, 0);
  t.after(site.close);
  assert.equal((await exchange(site, '/inside.html')).body, 'inside');
  for (const path of ['/../outside.html', '/%2e%2e/outside.html', '/..%2foutside.html', '/details/../../outside.html',
    '/details/..%2f..%2foutside.html', '//outside.html', '/inside.html%00', '/inside.html/', '/%2e%2e%2f%2e%2e%2fetc%2fpasswd',
    '/inside%2ehtml', '/sources/' + sha + '/inside.html', '/' + 'a'.repeat(300) + '.html']) {
    const reply = await exchange(site, path);
    assert.deepEqual([path, reply.status, reply.body], [path, 404, '']);
  }
});

test('a symbolic link is not served, nor is a file reached through a linked directory that leaves the export', async t => {
  const { root, directory } = await exported(t);
  const name = `details/${sha}-${'0'.repeat(64)}.json`;
  await mkdir(join(root, 'outside'));
  await writeFile(join(root, 'outside.js'), 'outside');
  await writeFile(join(root, 'outside', `${sha}-${'0'.repeat(64)}.json`), 'outside');
  await writeFile(join(directory, 'real.js'), 'real');
  await symlink(join(root, 'outside.js'), join(directory, 'escape.js'));
  await symlink('real.js', join(directory, 'alias.js'));
  await rm(join(directory, 'details'), { recursive: true, force: true });
  await symlink(join(root, 'outside'), join(directory, 'details'));
  const site = await serveExportedSite(directory, 0);
  t.after(site.close);
  const replies = await Promise.all(['escape.js', 'alias.js', 'real.js', name].map(path => exchange(site, `/${path}`)));
  assert.deepEqual(replies.map(reply => [reply.status, reply.body]), [[404, ''], [404, ''], [200, 'real'], [404, '']]);
});

test('the exported site serves sources only through a local source locator, and only when a reader is given', async t => {
  const reads: string[] = [];
  const access = { async read(revision: string, path: string) { reads.push(`${revision}/${path}`); return Buffer.from('source'); } };
  for (const [sources, reader, status] of [[true, access, 200], [false, access, 404], [true, undefined, 404]] as const) {
    const { directory } = await exported(t, sources);
    const site = await serveExportedSite(directory, 0, reader);
    t.after(site.close);
    assert.equal((await exchange(site, `/sources/${sha}/src/a.js`)).status, status);
  }
  assert.deepEqual(reads, [`${sha}/src/a.js`]);
});

const revision = (digit: string) => digit.repeat(40);
const summaryOf = (extra: Partial<ViewerSummary>): ViewerSummary => ({ schema: summarySchema, commits: [], ...extra }) as unknown as ViewerSummary;

test('in a change export a source is served at the head for a changed path and at the merge base for a previous path only', async () => {
  const head = revision('a');
  const mergeBase = revision('b');
  const summary = summaryOf({ change: { review: { head, mergeBase }, files: [{ path: 'new.js' }, { path: 'kept.js', previous: 'old.js' }] } } as never);
  const reads: string[] = [];
  const site = await serveExportedAssets(summary, async () => undefined, 0, { async read(rev, path) { reads.push(`${rev}/${path}`); return Buffer.from(path); } });
  try {
    const status = async (rev: string, path: string) => (await exchange(site, `/sources/${rev}/${path}`)).status;
    assert.equal(await status(head, 'new.js'), 200);
    assert.equal(await status(head, 'kept.js'), 200);
    assert.equal(await status(mergeBase, 'old.js'), 200);
    assert.equal(await status(mergeBase, 'new.js'), 404);
    assert.equal(await status(head, 'old.js'), 404);
    assert.equal(await status(mergeBase, 'kept.js'), 404);
    assert.equal(await status(revision('c'), 'new.js'), 404);
    assert.deepEqual(reads, [`${head}/new.js`, `${head}/kept.js`, `${mergeBase}/old.js`]);
  } finally {
    site.close();
  }
});

function legacyAsset(rev: string, path: string) {
  return JSON.stringify({ schema: 'urn:repometry:schema:viewer-inspection:1', sha: rev, inspection: { metrics: { files: [{ path }] }, findings: [], diagnostics: [] } });
}

test('a source is served from an inspection of the older viewer format, listed by its file rows', async () => {
  const rev = revision('a');
  const detail = `details/${rev}-${'0'.repeat(64)}.json`;
  const summary = summaryOf({ commits: [{ sha: rev, detail }] } as never);
  const files = new Map([[detail, Buffer.from(legacyAsset(rev, 'src/a.js'))], [`details/${revision('b')}-${'0'.repeat(64)}.json`, Buffer.from(legacyAsset(revision('c'), 'src/a.js'))]]);
  const site = await serveExportedAssets(summary, async name => files.get(name), 0, { async read() { return Buffer.from('source'); } });
  try {
    assert.equal((await exchange(site, `/sources/${rev}/src/a.js`)).status, 200);
    assert.equal((await exchange(site, `/sources/${rev}/src/b.js`)).status, 404);
    assert.equal((await exchange(site, `/sources/${revision('d')}/src/a.js`)).status, 404);
  } finally {
    site.close();
  }
});

test('an inspection that names another commit than its route authorizes no source', async () => {
  const rev = revision('a');
  const detail = `details/${rev}-${'0'.repeat(64)}.json`;
  const summary = summaryOf({ commits: [{ sha: rev, detail }] } as never);
  const site = await serveExportedAssets(summary, async name => name === detail ? Buffer.from(legacyAsset(revision('b'), 'src/a.js')) : undefined, 0,
    { async read() { return Buffer.from('source'); } });
  try {
    assert.equal((await exchange(site, `/sources/${rev}/src/a.js`)).status, 404);
  } finally {
    site.close();
  }
});

test('older commits are found through the history blocks, which are read once and retried after a damaged read', async () => {
  const older = revision('e');
  const detail = `details/${older}-${'0'.repeat(64)}.json`;
  const block = `history/${'f'.repeat(64)}.json`;
  const rows = Array.from({ length: summaryBlockSize }, (_, index) => ({
    sha: index === 0 ? older : index.toString(16).padStart(40, '0'), quality: { complete: true }, ...(index === 0 ? { detail } : {}),
  }));
  let blockReads = 0;
  let damaged = true;
  const file = async (name: string) => {
    if (name === block) { blockReads++; return Buffer.from(damaged ? '{}' : JSON.stringify({ schema: summarySchema, commits: rows })); }
    return name === detail ? Buffer.from(legacyAsset(older, 'src/a.js')) : undefined;
  };
  const site = await serveExportedAssets(summaryOf({ blocks: [block] }), file, 0, { async read() { return Buffer.from('source'); } });
  try {
    const status = async () => (await exchange(site, `/sources/${older}/src/a.js`)).status;
    assert.equal(await status(), 404);
    damaged = false;
    assert.equal(await status(), 200);
    assert.equal(await status(), 200);
    assert.equal(blockReads, 2);
  } finally {
    site.close();
  }
});
