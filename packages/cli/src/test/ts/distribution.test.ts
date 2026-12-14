import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { installedDistribution } from '../../main/ts/cli/distribution.js';

type Packages = Readonly<Record<string, { readonly exports?: unknown; readonly broken?: boolean; readonly files?: Readonly<Record<string, string>> }>>;

/** Runs a copy of the module in a directory whose node_modules holds only `packages`, so its package lookups see just those. */
async function installedIn(t: TestContext, packages: Packages): Promise<unknown> {
  const root = await mkdtemp(join(tmpdir(), 'repometry-distribution-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = await readFile(new URL('../../main/ts/cli/distribution.js', import.meta.url), 'utf8');
  await writeFile(join(root, 'distribution.mjs'), source.replace(/\/\/# sourceMappingURL=.*$/, ''));
  for (const [name, { exports, broken, files = {} }] of Object.entries(packages)) {
    const directory = join(root, 'node_modules', name);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'package.json'), broken ? '{ not json' : JSON.stringify({ name, version: '1.0.0', type: 'module', exports }));
    for (const [file, text] of Object.entries(files)) {
      await mkdir(dirname(join(directory, file)), { recursive: true });
      await writeFile(join(directory, file), text);
    }
  }
  const module = await import(join(root, 'distribution.mjs')) as typeof import('../../main/ts/cli/distribution.js');
  return module.installedDistribution();
}

const entry = { 'distribution.js': 'export default { marker: "installed" };' };

test('the installed distribution of this repository is the one that carries every official plugin', async () => {
  const installed = await installedDistribution();
  assert.equal(installed.name, 'all');
  assert.ok(installed.distribution);
});

test('the CLI has no distribution when neither package is installed or one does not export its distribution entry', async t => {
  assert.deepEqual(await installedIn(t, {}), { name: 'cli' });
  assert.deepEqual(await installedIn(t, { repometry: { exports: { '.': './x.js' } } }), { name: 'cli' });
});

test('a distribution that predates the optional entry is skipped for the next candidate, and the first one found wins', async t => {
  const modern = { exports: { './internal/distribution': './distribution.js' }, files: entry };
  const old = { exports: { '.': './index.js' }, files: { 'index.js': '' } };
  assert.deepEqual(await installedIn(t, { '@repometry/all': old, repometry: modern }), { name: 'repometry', distribution: { marker: 'installed' } });
  assert.deepEqual(await installedIn(t, { '@repometry/all': { ...modern, files: { 'distribution.js': 'export default { marker: "all" };' } }, repometry: modern }),
    { name: 'all', distribution: { marker: 'all' } });
});

test('a distribution whose package file cannot be read is an error, not a missing distribution', async t => {
  await assert.rejects(installedIn(t, { '@repometry/all': { broken: true } }), /package\.json/i);
});
