import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { DockerToolRunner } from '../../main/ts/api/process/docker-tool-runner.js';

const image = process.env.REPOMETRY_TOOL_TEST_IMAGE;
const invocation = { argv: ['node', '--version'], files: [], timeoutMs: 5_000, maxOutputBytes: 4_096 };

test('the tool runner rejects paths outside the snapshot and invalid limits before launching', async () => {
  const runner = new DockerToolRunner('local-analyzer');
  assert.deepEqual(JSON.parse(runner.implementation)[2], ['--memory', '1073741824', '--cpus', '2', '--pids-limit', '128']);
  await assert.rejects(runner.run({ ...invocation, files: [{ path: '../outside.txt', bytes: Buffer.from('x') }] }), /snapshot path/);
  await assert.rejects(runner.run({ ...invocation, timeoutMs: 0 }), /timeout/);
  await assert.rejects(runner.run({ ...invocation, maxOutputBytes: 0 }), /output limit/);
});

test('Docker tools receive stdin and read-only source bytes without outbound networking', { skip: !image }, async () => {
  const runner = new DockerToolRunner(image!, { memoryBytes: 256 * 1024 * 1024, pidsLimit: 32 });
  const script = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import net from 'node:net';
    import os from 'node:os';
    assert.equal(fs.readFileSync('source/file.txt', 'utf8'), 'source');
    assert.throws(() => fs.writeFileSync('source/file.txt', 'changed'), { code: 'EROFS' });
    assert.equal(process.env.HOME, '/tmp');
    fs.writeFileSync('/tmp/fixture-cache', 'cached');
    assert.equal(fs.readFileSync('/tmp/fixture-cache', 'utf8'), 'cached');
    assert.deepEqual(Object.values(os.networkInterfaces()).flat().filter(entry => !entry.internal), []);
    assert.equal(process.env.REPOMETRY_TOOL_TEST_IMAGE, undefined);
    await new Promise((resolve, reject) => {
      const socket = net.connect({ host: '192.0.2.1', port: 80 });
      socket.once('connect', () => { socket.destroy(); reject(Error('unexpected network access')); });
      socket.once('error', error => error.code === 'ENETUNREACH' ? resolve() : reject(error));
    });
    process.stdout.write(fs.readFileSync(0));
    process.stderr.write('tool warning');
    process.exitCode = 7;
  `;
  const result = await runner.run({ ...invocation, argv: ['node', '--input-type=module', '-e', script],
    files: [{ path: 'source/file.txt', bytes: Buffer.from('source') }], stdin: Buffer.from('tool input') });
  assert.equal(result.exitCode, 7);
  assert.equal(Buffer.from(result.stdout).toString(), 'tool input');
  assert.equal(Buffer.from(result.stderr).toString(), 'tool warning');
});

test('a missing Docker image is reported as a startup failure', { skip: !image }, async () => {
  const runner = new DockerToolRunner(`repometry-fixture-missing:${randomUUID()}`);
  await assert.rejects(runner.run(invocation), /Docker could not start the tool.*125/);
});

test('Docker tools are stopped when they exceed the deadline or output limit', { skip: !image }, async () => {
  const runner = new DockerToolRunner(image!);
  await assert.rejects(runner.run({ ...invocation, argv: ['node', '-e', 'setInterval(() => {}, 100)'], timeoutMs: 1_000 }), /timed out/);
  await assert.rejects(runner.run({ ...invocation, argv: ['node', '-e', 'process.stdout.write("x".repeat(8192))'] }), /output limit/);
});

interface FakeDocker {
  /** What `docker run` does: exit with a code after writing output, read standard input, or wait. */
  readonly run?: { readonly signal?: boolean; readonly exit?: number; readonly stdout?: string; readonly stderr?: string; readonly echoStdin?: boolean; readonly hang?: boolean };
  /** One entry per `docker rm`: the stderr (NAME stands for the container) and exit code it answers with, the last entry repeating. */
  readonly rm?: readonly { readonly stderr?: string; readonly exit?: number }[];
}

/** Puts a stand-in `docker` first on PATH for the rest of the test and returns the arguments of each of its calls. */
async function fakeDocker(t: TestContext, behaviour: FakeDocker = {}): Promise<() => Promise<string[][]>> {
  const directory = await mkdtemp(join(tmpdir(), 'repometry-fake-docker-'));
  const log = join(directory, 'calls.log');
  await writeFile(join(directory, 'docker'), `#!/usr/bin/env node
const fs = require('node:fs');
const behaviour = ${JSON.stringify(behaviour)};
const args = process.argv.slice(2);
const previous = fs.existsSync(${JSON.stringify(log)}) ? fs.readFileSync(${JSON.stringify(log)}, 'utf8').split('\\n').filter(Boolean).map(line => JSON.parse(line)) : [];
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args[0] === 'rm') {
  const answers = behaviour.rm ?? [{}];
  const answer = answers[Math.min(previous.filter(call => call[0] === 'rm').length, answers.length - 1)];
  process.exitCode = answer.exit ?? 0;
  if (answer.stderr) process.stderr.write(answer.stderr.replace('NAME', args[3]));
  return;
}
const run = behaviour.run ?? {};
if (run.signal) process.kill(process.pid, 'SIGABRT');
else if (run.hang) setInterval(() => {}, 1000);
else {
  const chunks = [];
  process.stdin.on('data', chunk => chunks.push(chunk)).on('end', () => {
    process.stdout.write(run.echoStdin ? Buffer.concat(chunks) : (run.stdout ?? ''));
    process.stderr.write(run.stderr ?? '');
    process.exitCode = run.exit ?? 0;
  });
}
`, { mode: 0o755 });
  const original = process.env.PATH;
  process.env.PATH = [directory, dirname(process.execPath), original].filter(Boolean).join(delimiter);
  t.after(async () => { process.env.PATH = original; await rm(directory, { recursive: true, force: true }); });
  return async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]);
}

const posix = { skip: process.platform === 'win32' };

test('a Docker runner refuses an image name that is empty or holds whitespace, and limits that are not positive integers', () => {
  for (const image of ['', 'a b', 'a\tb', 'a\nb', 'a\0b']) assert.throws(() => new DockerToolRunner(image), { message: 'A locally available Docker image is required' }, JSON.stringify(image));
  for (const limits of [{ memoryBytes: 0 }, { memoryBytes: -1 }, { memoryBytes: 1.5 }, { memoryBytes: Number.NaN }, { pidsLimit: 0 }, { pidsLimit: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.throws(() => new DockerToolRunner('image', limits), { message: 'Docker memory and process limits must be positive integers' }, JSON.stringify(limits));
  }
});

test('the Docker command line isolates the tool: no network, read-only root, no capabilities, no pulls, the snapshot read-only and the image after the separator', posix, async t => {
  const calls = await fakeDocker(t, { run: { exit: 7, stdout: 'out', stderr: 'err', echoStdin: false } });
  const result = await new DockerToolRunner('local-analyzer', { memoryBytes: 2048, pidsLimit: 9 })
    .run({ ...invocation, argv: ['lint', '--flag', 'x y'], files: [{ path: 'a/b.txt', bytes: Buffer.from('b') }], stdin: Buffer.from('in') });
  assert.deepEqual([result.exitCode, result.stdout.toString(), result.stderr.toString()], [7, 'out', 'err']);
  const [first, ...rest] = await calls();
  const [run, ...args] = first!;
  assert.deepEqual(rest, []);
  assert.equal(run, 'run');
  const has = (...sequence: string[]) => args.some((_, index) => sequence.every((item, offset) => args[index + offset] === item));
  for (const sequence of [['--rm'], ['--network', 'none'], ['--read-only'], ['--cap-drop', 'ALL'], ['--security-opt', 'no-new-privileges'], ['--pull', 'never'],
    ['--memory', '2048'], ['--pids-limit', '9'], ['--workdir', '/snapshot'], ['--entrypoint', 'lint'], ['--env', 'HTTPS_PROXY='], ['--env', 'http_proxy=']]) {
    assert.ok(has(...sequence), sequence.join(' '));
  }
  const mount = args[args.indexOf('--mount') + 1]!;
  assert.match(mount, /^type=bind,"source=.*",target=\/snapshot,readonly$/);
  assert.deepEqual(args.slice(args.indexOf('--') ), ['--', 'local-analyzer', '--flag', 'x y']);
  assert.ok(args[args.indexOf('--name') + 1]!.startsWith('repometry-tool-'));
});

test('the Docker runner passes standard input to the tool and removes the snapshot directory afterwards', posix, async t => {
  const calls = await fakeDocker(t, { run: { echoStdin: true } });
  const result = await new DockerToolRunner('image').run({ ...invocation, stdin: Buffer.from('payload'), files: [{ path: 'f.txt', bytes: Buffer.from('f') }] });
  assert.deepEqual([result.exitCode, result.stdout.toString()], [0, 'payload']);
  const args = (await calls())[0]!.slice(1);
  const source = /source=([^,"]*)/.exec(args[args.indexOf('--mount') + 1]!)![1]!;
  await assert.rejects(readFile(join(source, 'f.txt')), { code: 'ENOENT' });
});

test('exit codes 125 and 127 mean Docker could not start the tool, and the last stderr lines are in the message with secrets redacted', posix, async t => {
  for (const exit of [125, 127]) {
    await fakeDocker(t, { run: { exit, stderr: 'docker: Error response\npassword=hunter2 leaked\nlast line\n' } });
    await assert.rejects(new DockerToolRunner('image').run(invocation), {
      message: `Docker could not start the tool (exit code ${exit})\ndocker: Error response\n[redacted tool output]\nlast line`,
    });
  }
  await fakeDocker(t, { run: { exit: 1, stderr: 'ordinary tool failure' } });
  assert.equal((await new DockerToolRunner('image').run(invocation)).exitCode, 1);
});

test('a tool that outlives its deadline or its output limit is rejected and its container is removed by name', posix, async t => {
  const calls = await fakeDocker(t, { run: { hang: true } });
  await assert.rejects(new DockerToolRunner('image').run({ ...invocation, timeoutMs: 1000 }), { message: 'Tool timed out' });
  // The deadline may pass before the stand-in has started, so only the removal is certain to be logged.
  const [remove] = (await calls()).filter(call => call[0] === 'rm');
  assert.match(remove!.join(' '), /^rm -f -v repometry-tool-[0-9a-f-]{36}$/);
  const flood = await fakeDocker(t, { run: { stdout: 'x'.repeat(5000) } });
  await assert.rejects(new DockerToolRunner('image').run({ ...invocation, maxOutputBytes: 100 }), { message: 'Tool exceeded the output limit' });
  assert.equal((await flood()).filter(call => call[0] === 'rm').length, 1);
});

test('container removal retries while Docker is still removing the container and stops at once when it is gone', posix, async t => {
  const calls = await fakeDocker(t, { run: { hang: true }, rm: [{ stderr: 'removal of container NAME is already in progress', exit: 1 },
    { stderr: 'Error: No such container: NAME', exit: 1 }, { stderr: 'unexpected second removal', exit: 1 }] });
  await assert.rejects(new DockerToolRunner('image').run({ ...invocation, timeoutMs: 1000 }), { message: 'Tool timed out' });
  assert.deepEqual((await calls()).map(call => call[0]).filter(name => name === 'rm'), ['rm', 'rm']);
});

test('a cleanup that Docker refuses is reported as unconfirmed, with Docker error as its cause', posix, async t => {
  await fakeDocker(t, { run: { hang: true }, rm: [{ stderr: 'permission denied', exit: 1 }] });
  await assert.rejects(new DockerToolRunner('image').run({ ...invocation, timeoutMs: 1000 }), (error: Error) => {
    assert.equal(error.message, 'Could not confirm Docker tool cleanup');
    assert.match(String((error.cause as { stderr?: string }).stderr), /permission denied/);
    return true;
  });
});

test('a machine without a docker executable is told that the tool could not run, not that a cleanup failed', posix, async t => {
  const empty = await mkdtemp(join(tmpdir(), 'repometry-no-docker-'));
  const original = process.env.PATH;
  process.env.PATH = empty;
  t.after(async () => { process.env.PATH = original; await rm(empty, { recursive: true, force: true }); });
  await assert.rejects(new DockerToolRunner('image').run(invocation), (error: Error) => {
    assert.equal(error.message, 'Could not run the Docker tool');
    assert.equal((error.cause as { code?: string }).code, 'ENOENT');
    return true;
  });
});

test('a Docker client that dies from a signal is reported as not run, with the cause, and its container is still removed', posix, async t => {
  const calls = await fakeDocker(t, { run: { signal: true } });
  await assert.rejects(new DockerToolRunner('image').run(invocation), (error: Error) => {
    assert.equal(error.message, 'Could not run the Docker tool');
    assert.equal((error.cause as { signal?: string }).signal, 'SIGABRT');
    return true;
  });
  assert.equal((await calls()).filter(call => call[0] === 'rm').length, 1);
});
