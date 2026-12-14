import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Finding } from '@repometry/core/internal/model/finding.js';
import type { Invocation } from '../../main/ts/cli/arguments.js';
import { outputReports } from '../../main/ts/cli/reporting.js';

type Store = Parameters<typeof outputReports>[1];
type Config = Parameters<typeof outputReports>[3];

const finding: Finding = {
  tool: 'maintainability', rule: 'complexity', level: 'high', category: 'structure',
  path: 'src/a.js', line: 3, anchor: 'run', message: 'Complexity is 20.',
};

async function repository(t: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'repometry-reporting-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  t.mock.method(process.stderr, 'write', () => true);
  return root;
}

const invocation = (args: string[], remote = false, directory?: string): Invocation => ({ args, remote, directory, text: () => undefined, flag: () => false, many: () => [] });
const config = (reports: string[]) => ({ reports, components: undefined, source: 'none', branch: undefined }) as unknown as Config;
const storeOf = (summaries: { sha: string }[], findings: Finding[] = []) => ({ reader: {
  listSummaries: async () => summaries, read: async (subject: { id: string }) => ({ subject, findings }),
} }) as unknown as Store;

test('the Code Quality report is written for the latest saved commit of a store outside a repository', async t => {
  const root = await repository(t);
  await outputReports(root, storeOf([{ sha: 'a'.repeat(40) }], [finding, { ...finding, path: '../outside.js' }]), invocation([]), config(['codequality=quality/gl.json']));
  const written = JSON.parse(await readFile(join(root, 'quality', 'gl.json'), 'utf8')) as unknown[];
  assert.deepEqual(written, [{
    description: 'Complexity is 20.', check_name: 'maintainability/complexity', severity: 'critical',
    fingerprint: (written[0] as { fingerprint: string }).fingerprint, location: { path: 'src/a.js', lines: { begin: 3 } },
  }]);
  assert.match((written[0] as { fingerprint: string }).fingerprint, /^[a-f0-9]{64}$/);
  assert.ok((await readFile(join(root, 'quality', 'gl.json'), 'utf8')).endsWith(']\n'));
});

test('the Code Quality report of an empty store is an error and writes nothing', async t => {
  const root = await repository(t);
  await assert.rejects(outputReports(root, storeOf([]), invocation(['codequality=out.json'], false, root), config([])), /No saved commit inspection\. Run repometry analyze first\./);
  await assert.rejects(readFile(join(root, 'out.json')), { code: 'ENOENT' });
});

test('a report from a remote repository configured outside .repometry/report is refused before any output', async t => {
  const root = await repository(t);
  await mkdir(join(root, 'docs'));
  const refused = /Remote configuration must write reports inside \.repometry\/report/;
  await assert.rejects(outputReports(root, storeOf([]), invocation([], true), config(['json=docs/summary.json'])), refused);
  // The default location is inside .repometry/report, so the report goes on to the empty store.
  await assert.rejects(outputReports(root, storeOf([]), invocation([], true), config(['codequality'])), /No saved commit inspection/);
});
