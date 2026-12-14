import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { dockerLabel, inspectDockerImage } from '../../main/ts/compose/docker-image.js';

const id = 'sha256:' + 'a'.repeat(64);

/** Puts a stand-in `docker` first on PATH. The returned writer sets what it prints (nothing and exit status 1 for undefined). */
async function fakeDocker(t: TestContext): Promise<(output: string | undefined) => Promise<void>> {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-docker-image-'));
  const before = process.env.PATH;
  t.after(async () => {
    process.env.PATH = before;
    await rm(directory, { recursive: true, force: true });
  });
  process.env.PATH = directory;
  return output => writeFile(join(directory, 'docker'), '#!/bin/sh\n[ "$*" = "image inspect -- demo:1" ] || exit 3\n'
    + (output === undefined ? 'exit 1\n' : "printf '%s' '" + output + "'\n"), { mode: 0o755 });
}

const skip = { skip: process.platform === 'win32' };

test('a Docker image reference that could be read as an option or contains spaces is refused before Docker runs', async t => {
  for (const image of ['', '-v', '--format=x', 'demo image', 'demo;rm', ':1']) {
    await assert.rejects(inspectDockerImage(image, 'Plugin'), /Plugin must name a local Docker image/, image);
  }
});

test('the Docker image inspection returns the image ID and config of the one image named', skip, async t => {
  const answer = await fakeDocker(t);
  await answer('[{"Id":"' + id + '","Config":{"Labels":{"a":"b"}}}]');
  assert.deepEqual(await inspectDockerImage('demo:1', 'Plugin'), { id, config: { Labels: { a: 'b' } } });
});

test('the Docker image inspection names the reason when Docker is missing or fails', skip, async t => {
  await (await fakeDocker(t))(undefined);
  await assert.rejects(inspectDockerImage('demo:1', 'Plugin'), /^Error: Plugin could not inspect local Docker image demo:1$/);
  process.env.PATH = '';
  await assert.rejects(inspectDockerImage('demo:1', 'Plugin'), /^Error: Plugin requires Docker on PATH to read its image manifest$/);
});

test('the Docker image inspection refuses output that is not one image with a sha256 ID', skip, async t => {
  const cases: ReadonlyArray<[string, RegExp]> = [
    ['not json', /returned invalid Docker image inspection JSON/],
    ['', /returned invalid Docker image inspection JSON/],
    ['{}', /did not return one local Docker image/],
    ['[]', /did not return one local Docker image/],
    ['[{},{}]', /did not return one local Docker image/],
    ['[null]', /did not return a valid Docker image ID/],
    ['[{"Id":"abc"}]', /did not return a valid Docker image ID/],
    ['[{"Id":"sha256:' + 'A'.repeat(64) + '"}]', /did not return a valid Docker image ID/],
    ['[{"Id":7}]', /did not return a valid Docker image ID/],
  ];
  const answer = await fakeDocker(t);
  for (const [output, message] of cases) {
    await answer(output);
    await assert.rejects(inspectDockerImage('demo:1', 'Plugin'), message, output);
  }
});

test('the plugin label of a Docker image is parsed JSON, and a missing, blank or broken label is an error', () => {
  const config = (label: unknown) => ({ Labels: { 'repometry.plugin': label } });
  assert.deepEqual(dockerLabel(config('{"id":"x"}'), 'Plugin'), { id: 'x' });
  for (const value of [undefined, null, {}, { Labels: null }, { Labels: {} }, config(''), config('  '), config(5)]) {
    assert.throws(() => dockerLabel(value, 'Plugin'), /Plugin is missing the repometry.plugin image label/, JSON.stringify(value));
  }
  assert.throws(() => dockerLabel(config('{broken'), 'Plugin'), /Plugin has an invalid JSON repometry.plugin image label/);
});
