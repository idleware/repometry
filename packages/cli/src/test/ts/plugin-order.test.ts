import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Finding } from '@repometry/core/internal/model/finding.js';
import { createRepometry } from '../../main/ts/runtime.js';
import { languageJs } from './helpers/analysis.js';

const resource = async (name: string): Promise<unknown> => JSON.parse(await readFile(resolve('src/test/resources/plugin-order', name), 'utf8'));
/** Files every security plugin reports on. */
const snapshot = await resource('snapshot.json') as Record<string, string>;
/** The default inspection of the snapshot while actions-security and dockerfile were built in: its plugins in run order and findings. */
const recorded = await resource('default-inspection.json') as { readonly plugins: readonly string[]; readonly findings: readonly Finding[] };
const moved = new Set(['actions-security', 'dockerfile']);

async function inspectSnapshot(t: TestContext, plugins?: readonly string[]) {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-plugin-order-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(snapshot)) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), text);
  }
  const report = await createRepometry(languageJs).inspect({ directory, output: join(directory, '.repometry'), source: { workingTree: true },
    ...(plugins === undefined ? {} : { plugins }) });
  assert.deepEqual(report.diagnostics, []);
  return { plugins: (report.appliedConfig.plugins as { id: string }[]).map(({ id }) => id), findings: report.findings ?? [] };
}

test('the recorded default inspection has findings of the moved plugins between the others', () => {
  assert.deepEqual(recorded.plugins.filter(id => moved.has(id) || id === 'js-security' || id === 'npm-supply-chain'),
    ['js-security', 'actions-security', 'npm-supply-chain', 'dockerfile']);
  assert.deepEqual([...new Set(recorded.findings.map(({ tool }) => tool))].filter(tool => moved.has(tool)), ['actions-security', 'dockerfile']);
});

test('without the GitHub Actions and Dockerfile packages, the other plugins keep their order and findings', async t => {
  assert.deepEqual(await inspectSnapshot(t), {
    plugins: recorded.plugins.filter(id => !moved.has(id)),
    findings: recorded.findings.filter(({ tool }) => !moved.has(tool)),
  });
});

for (const plugins of [['@repometry/actions-security', '@repometry/dockerfile'], ['@repometry/dockerfile', '@repometry/actions-security']]) {
  test(`listing ${plugins.join(' and ')} restores the former default plugin order and findings`, async t => {
    // As plugin packages they report in the security category, as zizmor and advisories do, no longer in infrastructure.
    assert.deepEqual(await inspectSnapshot(t, plugins), {
      plugins: recorded.plugins,
      findings: recorded.findings.map(finding => moved.has(finding.tool) ? { ...finding, category: 'security' } : finding),
    });
  });
}
