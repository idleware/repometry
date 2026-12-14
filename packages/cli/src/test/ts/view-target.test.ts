import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { definitions } from '@repometry/core/internal/model/measurement.js';
import { exportSite } from '@repometry/report/internal/html/site/export-site.js';
import { reportSchema } from '@repometry/report/internal/json/validation/report.js';
import type { Report } from '@repometry/report/internal/json/validation/report.js';
import type { Invocation } from '../../main/ts/cli/arguments.js';
import { viewTarget } from '../../main/ts/cli/view-target.js';

async function temporary(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'repometry-view-target-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
const git = (cwd: string, ...args: string[]) => execFileSync('git', [...identity, ...args], { cwd, encoding: 'utf8' }).trim();

function invocation(target: string, options: Record<string, string> = {}): Invocation {
  return { args: [target], text: name => options[name], flag: () => false, many: () => [] };
}

function reportAt(id: string): Report {
  return {
    schema: reportSchema, subject: { kind: 'commit', id }, generatedAt: '2026-01-01T00:00:00.000Z', committedAt: '2026-01-01T00:00:00.000Z',
    appliedConfig: { profile: 'current' },
    definitions: { [definitions.lines]: 'Physical lines', [definitions.complexity]: 'Cyclomatic complexity' },
    status: 'complete', scope: { files: 1, parsed: 1 }, diagnostics: [], findings: [],
    measurements: [{ definition: definitions.lines, target: 'file', path: 'src/a.js', value: 1 },
      { definition: definitions.complexity, target: 'function', path: 'src/a.js', line: 1, name: 'first', value: 1 }],
  };
}

async function exportReport(report: Report, directory: string, local: boolean) {
  await exportSite({ list: async () => [report], read: async () => report }, directory,
    local ? { sources: { provider: 'local', url: './sources/{revision}/{path}' } } : {});
}

async function repository(t: TestContext) {
  const root = await temporary(t);
  git(root, 'init', '--quiet', '-b', 'main');
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'src', 'a.js'), 'export const a = 1;\n');
  git(root, 'add', '-A');
  git(root, 'commit', '--quiet', '-m', 'one');
  return { root, sha: git(root, 'rev-parse', 'HEAD') };
}

const body = async (site: { url: string }, path: string) => {
  const reply = await fetch(new URL(path, site.url));
  return { status: reply.status, text: await reply.text() };
};

test('an exported report directory is served as it is, and its sources come from the repository around it', async t => {
  const { root, sha } = await repository(t);
  const directory = join(root, 'html');
  await exportReport(reportAt(sha), directory, true);
  const site = await viewTarget(invocation(directory), 0);
  t.after(site.close);
  assert.equal(site.label, `${directory} (exported report)`);
  assert.equal((await body(site, '/summary.json')).status, 200);
  assert.deepEqual(await body(site, `/sources/${sha}/src/a.js`), { status: 200, text: 'export const a = 1;\n' });
  assert.equal((await body(site, `/sources/${sha}/src/unlisted.js`)).status, 404);
});

test('an exported report outside any repository serves no sources, even when it names local ones', async t => {
  const { sha } = await repository(t);
  const directory = join(await temporary(t), 'html');
  await exportReport(reportAt(sha), directory, true);
  const site = await viewTarget(invocation(directory), 0);
  t.after(site.close);
  assert.equal((await body(site, '/summary.json')).status, 200);
  assert.equal((await body(site, `/sources/${sha}/src/a.js`)).status, 404);
});

test('a Git ref that holds an exported report is served from the ref, with sources read from the local repository', async t => {
  const { root, sha } = await repository(t);
  const directory = await temporary(t);
  await exportReport(reportAt(sha), join(directory, 'html'), true);
  await cp(join(directory, 'html'), root, { recursive: true });
  git(root, 'add', '-A');
  git(root, 'commit', '--quiet', '-m', 'report');
  const site = await viewTarget(invocation(root, { store: 'git:HEAD' }), 0);
  t.after(site.close);
  assert.equal(site.label, `${root.split('/').pop()} (exported Git report)`);
  assert.equal((await body(site, '/summary.json')).status, 200);
  assert.deepEqual(await body(site, `/sources/${sha}/src/a.js`), { status: 200, text: 'export const a = 1;\n' });
});

test('a directory that is neither a repository, a store nor an export is refused with what was expected', async t => {
  const empty = await temporary(t);
  await assert.rejects(viewTarget(invocation(empty), 0), { message: `No report at ${empty}: expected a repository, a .repometry folder or an exported report` });
});

test('a repository without saved inspections is refused with the way to create them', async t => {
  const { root } = await repository(t);
  await assert.rejects(viewTarget(invocation(root), 0), { message: `No saved inspections in ${join(root, '.repometry')}. Run repometry analyze first.` });
});
