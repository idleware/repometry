import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const bin = fileURLToPath(new URL('./cli/main.js', import.meta.resolve('repometry')));
const denyConnections = `
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import dns from 'node:dns';
import dgram from 'node:dgram';

const deny = operation => () => {
  appendFileSync(process.env.EGRESS_LOG, operation + '\\n');
  throw new Error('Unexpected outbound ' + operation);
};
net.Socket.prototype.connect = deny('TCP');
dgram.Socket.prototype.connect = deny('UDP connect');
dgram.Socket.prototype.send = deny('UDP send');
for (const resolver of [dns, dns.promises]) {
  // listen() uses lookup() for literal addresses, a Node fast path with no DNS traffic.
  const lookup = resolver.lookup;
  resolver.lookup = (host, ...args) => net.isIP(host) ? lookup.call(resolver, host, ...args) : deny('DNS lookup')();
  for (const name of Object.keys(resolver)) {
    if (/^(resolve|reverse|lookupService)/.test(name) && typeof resolver[name] === 'function') resolver[name] = deny('DNS ' + name);
  }
  for (const name of Object.getOwnPropertyNames(resolver.Resolver.prototype)) {
    if (/^(resolve|reverse)/.test(name)) resolver.Resolver.prototype[name] = deny('DNS ' + name);
  }
}
syncBuiltinESMExports();
`;

test('the packaged CLI entry point analyzes, exports and serves a local report without opening an outgoing connection', { timeout: 180_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'repometry-offline-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const preload = join(root, '.repometry', 'deny-egress.mjs');
  const log = join(root, '.repometry', 'egress.log');
  const gitEnv = { ...process.env, GIT_ALLOW_PROTOCOL: 'file', GIT_NO_LAZY_FETCH: '1' };
  await exec('git', ['clone', '--quiet', '--shared', '--no-checkout', '--template=', '--', resolve('../..'), root], { env: gitEnv });
  const { stdout: head } = await exec('git', ['rev-parse', 'HEAD'], { cwd: root, env: gitEnv });
  await mkdir(join(root, '.repometry'));
  await writeFile(preload, denyConnections);
  const env = { ...gitEnv, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`, EGRESS_LOG: log,
    GIT_TRACE: join(root, '.repometry', 'git.log') };
  const options = { cwd: root, env, timeout: 60_000 };
  await assert.rejects(exec(process.execPath, ['-e', 'require("node:net").connect(9, "127.0.0.1")'], options), /Unexpected outbound TCP/);
  assert.equal(await readFile(log, 'utf8'), 'TCP\n');
  await writeFile(log, '');

  const { stdout } = await exec(process.execPath, [bin, 'analyze', '--no-config',
    '--exclude', 'packages', '--exclude', 'docs', '--exclude', '.github', '--exclude', '.gitlab'], options);
  const report = JSON.parse(stdout);
  assert.deepEqual(report.subject, { kind: 'commit', id: head.trim() });
  assert.ok(report.scope.parsed > 0);
  await exec(process.execPath, [bin, 'report', 'html', '--source', 'none'], options);
  assert.match(await readFile(join(root, '.repometry', 'report', 'html', 'index.html'), 'utf8'), /<title>.*Repometry/);

  const viewer = spawn(process.execPath, [bin, 'view'], { cwd: root, env });
  const closed = once(viewer, 'close');
  viewer.stdout.resume();
  let stderr = '';
  const ready = new Promise<string>(resolve => viewer.stderr.setEncoding('utf8').on('data', data => {
    stderr += data;
    const url = /^http:\/\/127\.0\.0\.1:\d+\/\s*$/m.exec(stderr)?.[0]?.trim();
    if (url) resolve(url);
  }));
  const stop = setTimeout(() => viewer.kill(), 60_000);
  try {
    const url = await Promise.race([ready, closed.then(() => { throw new Error(stderr || 'Viewer stopped before it was ready'); })]);
    const response = await fetch(new URL('summary.json', url), { signal: AbortSignal.timeout(30_000) });
    assert.equal(response.status, 200);
    const summary = await response.text();
    assert.equal(typeof JSON.parse(summary).schema, 'string');
    assert.ok(summary.includes(head.trim()));
  } finally {
    clearTimeout(stop);
    viewer.kill();
    await closed;
  }
  assert.equal(await readFile(log, 'utf8'), '');
  assert.doesNotMatch(await readFile(env.GIT_TRACE, 'utf8'), /built-in: git (?:clone|fetch|pull|ls-remote)\b|git[- ]remote-(?:https?|ext|ftp)|\bssh\b/);
});
