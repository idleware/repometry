import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import v8 from 'node:v8';
import { preferWasmBaseline } from '../../main/ts/cli/wasm-tiering.js';

test('the WebAssembly grammars keep their baseline code: both tiering flags are switched off together', t => {
  const set = t.mock.method(v8, 'setFlagsFromString', () => undefined);
  preferWasmBaseline();
  assert.deepEqual(set.mock.calls.map(call => call.arguments), [['--no-wasm-tier-up --no-wasm-dynamic-tiering']]);
});

test('this Node.js knows both flags: the CLI starts without a word on stderr', () => {
  // V8 answers an unknown flag with a line on stderr and carries on, so a release that drops one shows up here.
  const run = spawnSync(process.execPath, [resolve('target/main/ts/cli/main.js'), '--version'], { encoding: 'utf8' });
  assert.deepEqual([run.status, run.stderr], [0, '']);
  assert.match(run.stdout, /^\d+\.\d+\.\d+/);
});

test('every process that compiles a grammar sets the flags as it starts: the CLI and each range worker', () => {
  const source = (name: string) => readFileSync(resolve('src/main/ts/cli', name), 'utf8');
  // File threads share their process, so the two process entries cover them.
  assert.match(source('run.ts'), /export async function runCli\([^)]*\): Promise<void> \{\n {2}try \{\n {4}preferWasmBaseline\(\);/);
  assert.match(source('range-worker.ts'), /^preferWasmBaseline\(\);$/m);
});
