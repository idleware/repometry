import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { promisify } from 'node:util';
import { clearCaches } from '../../main/ts/api/cache/root.js';
import { gitExecutable } from '../../main/ts/api/git/git-executable.js';
import { parseRepositoryUrl, prefetchCommits, runGit, withCachedRepository } from '../../main/ts/api/git/remote-repository.js';
import type { RemoteGit } from '../../main/ts/api/git/remote-repository.js';
import type { Invocation } from '../../main/ts/cli/arguments.js';
import { loadConfig, readConfig } from '../../main/ts/cli/config.js';
import { configuredPath } from '../../main/ts/cli/config-path.js';

const url = 'https://github.com/google/zx.git';
const address = parseRepositoryUrl(url)!;
const exec = promisify(execFile);

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'repometry-remotes-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('repository targets distinguish folders from supported Git URLs', () => {
  for (const folder of ['.', './analyze', '../repo', '/tmp/has space', 'C:\\repos\\thing']) {
    assert.equal(parseRepositoryUrl(folder), undefined);
  }
  assert.deepEqual(address, { url, cacheKey: ['github.com', 'google', 'zx'] });
  assert.deepEqual(parseRepositoryUrl('ssh://git@git.example:2222/group/tools/project.git')?.cacheKey,
    ['git.example-2222', 'group', 'tools', 'project']);
  assert.deepEqual(parseRepositoryUrl('git@git.example:/group/project.git')?.cacheKey, ['git.example', 'group', 'project']);
  for (const unsupported of [
    'http://github.com/google/zx.git', 'file:///tmp/zx', 'file:/tmp/zx', 'ext::foo', '-opt',
    'https://github.com', 'https://github.com/owner/..', 'https://github.com/owner/%2e%2e/zx',
    'https://github.com/owner/z%2fx', 'https://github.com/owner/.git/zx', 'https://github.com/owner/.git',
    'https://user:token@github.com/owner/repo', 'https://github.com/owner/repo?x=1', 'git@-:repo.git',
  ]) assert.throws(() => parseRepositoryUrl(unsupported), /Use a folder or an HTTPS or SSH Git URL/);
});

test('the cache clones once, updates the default branch and keeps its store', async t => {
  const root = await fixture(t);
  const calls: string[][] = [];
  const git: RemoteGit = async (_cwd, args) => {
    calls.push([...args]);
    if (args[0] === 'clone') await mkdir(join(args.at(-1)!, '.git'), { recursive: true });
    if (args[0] === 'config' && args[1] === '--local') return url + '\n';
    if (args[0] === 'symbolic-ref') return 'refs/remotes/origin/main\n';
    return '';
  };
  const expected = join(root, 'repos', 'github.com', 'google', 'zx');
  await withCachedRepository(root, address, async path => {
    assert.equal(path, expected);
    await mkdir(join(path, '.repometry'));
    await writeFile(join(path, '.repometry', 'example'), 'saved');
    await assert.rejects(withCachedRepository(root, address, async () => {}, git), /already in use/);
    await assert.rejects(clearCaches(root), /repository is in use/);
  }, git);
  await withCachedRepository(root, address, async path => {
    assert.equal(path, expected);
    assert.equal(await readFile(join(path, '.repometry', 'example'), 'utf8'), 'saved');
  }, git);
  assert.equal(calls.filter(args => args[0] === 'clone').length, 1);
  assert.deepEqual(calls[0]?.slice(0, -1), ['clone', '--progress', '--filter=blob:none', '--no-recurse-submodules', '--template=', '--no-checkout', '--', url]);
  assert.ok(calls.some(args => args.join(' ') === 'fetch --progress --prune --no-recurse-submodules origin'));
  assert.ok(calls.some(args => args.join(' ') === 'remote set-head origin --auto'));
  // A clone is reused without the network when the caller only reads it.
  const before = calls.length;
  await withCachedRepository(root, address, async path => assert.equal(path, expected), git, { refresh: false });
  assert.deepEqual(calls.slice(before).filter(args => args.includes('fetch') || args.includes('set-head') || args.includes('checkout')), []);
  assert.equal(calls.filter(args => args.includes('checkout') && args.includes('refs/remotes/origin/HEAD')).length, 2);
  await withCachedRepository(root, parseRepositoryUrl('git@github.com:google/zx.git')!, async path => assert.equal(path, expected), git);
  assert.ok(calls.some(args => args.join(' ') === 'remote set-url origin git@github.com:google/zx.git'));
  assert.equal(calls.filter(args => args[0] === 'clone').length, 1);
  await clearCaches(root);
  await assert.rejects(readFile(join(expected, '.repometry', 'example')), { code: 'ENOENT' });
});

test('a remote cannot occupy its report store and a failed clone is retryable', async t => {
  const root = await fixture(t);
  let entries = '.repometry\0';
  const git: RemoteGit = async (_cwd, args) => {
    if (args[0] === 'clone') await mkdir(join(args.at(-1)!, '.git'), { recursive: true });
    if (args[0] === 'symbolic-ref') return 'refs/remotes/origin/main\n';
    return args[0] === 'ls-tree' ? entries : '';
  };
  await assert.rejects(withCachedRepository(root, address, async () => assert.fail('Unexpected checkout'), git), /tracked .repometry/);
  entries = 'index.js\0';
  await withCachedRepository(root, address, async path => {
    assert.equal(path, join(root, 'repos', 'github.com', 'google', 'zx'));
  }, git);
});

test('a remote config uses installed plugins and cannot follow paths into external or Git metadata files', async t => {
  const parent = await fixture(t);
  const root = join(parent, 'repo');
  await mkdir(join(root, '.git'), { recursive: true });
  const input: Invocation = { args: [], remote: true, directory: root, text: () => undefined, flag: () => false, many: () => [] };
  const file = join(root, 'repometry.config.json');
  await writeFile(file, JSON.stringify({ plugins: ['./plugin.mjs'] }));
  await writeFile(join(root, 'plugin.mjs'), 'throw new Error("local module loaded");\n');
  for (const metadataOnly of [false, true]) {
    await assert.rejects(readConfig(root, input, metadataOnly), /installed plugin from @repometry or a trusted --config/);
    for (const use of ['docker:example', 'npm:semver', 'missing-plugin']) {
      await assert.rejects(loadConfig({ plugins: [use] }, { root, file, metadataOnly, remote: true }),
        /installed plugin from @repometry or a trusted --config/);
    }
  }
  const official = await loadConfig({ plugins: ['npm:@repometry/advisories'] }, { root, file, metadataOnly: true, remote: true });
  assert.ok(official.plugins.some(({ id }) => id === 'advisories'));
  for (const plugin of [{ use: '@repometry/advisories', options: { baseUrl: 'https://mirror.example' } },
    { use: 'npm:@repometry/registry', options: { mirrors: { npm: 'https://mirror.example' } } }]) {
    await assert.rejects(loadConfig({ plugins: [plugin] }, { root, file, remote: true }), /trusted --config/);
  }
  const config = await readConfig(root, { ...input, flag: key => key === 'no-config' });
  assert.deepEqual(config.exclude, []);
  const trusted = { ...input, text: (name: string) => name === 'config' ? file : undefined };
  await assert.rejects(readConfig(root, trusted), /local module loaded/);
  await assert.rejects(configuredPath(root, '.git/config', 'reports', true), /Git metadata/);
  if (process.platform !== 'win32') {
    const outside = join(parent, 'outside.json');
    await writeFile(outside, '{}');
    await rm(file);
    await symlink(outside, file);
    await assert.rejects(readConfig(root, input), /configuration paths must stay inside the repository/);
    await symlink('.git', join(root, 'metadata'));
    await assert.rejects(configuredPath(root, 'metadata/config', 'imports', true), /Git metadata/);
  }
});

test('the remote shortcut analyzes then serves the report with one resolution, and view only reads it',
  { skip: process.platform === 'win32' }, async t => {
    const root = await fixture(t);
    const repository = execFileSync(gitExecutable(), ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    const cache = join(root, 'cache');
    const gitLog = join(root, 'git.log');
    const shim = join(root, 'git');
    await writeFile(shim, [
      '#!/usr/bin/env node',
      'const { appendFileSync } = require("node:fs");',
      'const { spawnSync } = require("node:child_process");',
      'const args = process.argv.slice(2);',
      'let actual = args;',
      'if (args.includes("clone")) {',
      '  if (process.env.GIT_LFS_SKIP_SMUDGE !== "1" || process.env.GIT_TERMINAL_PROMPT !== "0" || process.env.GIT_ALLOW_PROTOCOL !== "https:ssh") process.exit(83);',
      '  appendFileSync(process.env.TEST_GIT_LOG, "clone\\n");',
      '  actual = ["clone", "--shared", "--no-checkout", "--template=", "--", process.env.TEST_REPOSITORY, args.at(-1)];',
      '} else if (args.includes("fetch") || args.includes("set-head")) {',
      '  appendFileSync(process.env.TEST_GIT_LOG, args.includes("fetch") ? "fetch\\n" : "set-head\\n");',
      '  process.exit(0);',
      '}',
      'const env = { ...process.env };',
      'if (args.includes("clone")) delete env.GIT_ALLOW_PROTOCOL;',
      'const result = spawnSync(process.env.TEST_REAL_GIT, actual, { env, stdio: "inherit" });',
      'if (result.status === 0 && args.includes("clone")) {',
      '  const commands = [["remote", "set-url", "origin", args.at(-2)], ["update-ref", "refs/remotes/origin/test-default", "HEAD"],',
      '    ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/test-default"]];',
      '  for (const command of commands) {',
      '    const setup = spawnSync(process.env.TEST_REAL_GIT, ["-C", args.at(-1), ...command], { stdio: "inherit" });',
      '    if (setup.status !== 0) process.exit(setup.status ?? 1);',
      '  }',
      '}',
      'process.exit(result.status ?? 1);',
      '',
    ].join('\n'), { mode: 0o755 });
    const main = resolve('target/main/ts/cli/main.js');
    const env = { ...process.env, PATH: root + delimiter + process.env.PATH, REPOMETRY_CACHE_DIR: cache,
      TEST_GIT_LOG: gitLog, TEST_REPOSITORY: repository, TEST_REAL_GIT: gitExecutable() };

    async function view(args: readonly string[], remote = true) {
      const child = spawn(process.execPath, [main, ...args], { cwd: root, env });
      let stdout = '', stderr = '';
      child.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
      child.stderr.setEncoding('utf8');
      const closed = once(child, 'close');
      try {
        const ready = new Promise<string>(resolve => child.stderr.on('data', chunk => {
          stderr += chunk;
          const address = /^Serving [^\n]+\n(http:\/\/\S+)\n/m.exec(stderr)?.[1];
          if (address) resolve(address);
        }));
        const address = await Promise.race([ready, closed.then(() => { throw new Error(stderr); })]);
        const response = await fetch(new URL('summary.json', address));
        assert.equal(response.status, 200);
        const summary = await response.text();
        if (remote) assert.match(summary, /raw\.githubusercontent\.com.*google.*zx/);
        else assert.match(summary, /\.\/sources\//);
        assert.equal(stdout, '');
        return stderr;
      } finally {
        child.kill('SIGTERM');
        await closed;
      }
    }

    assert.match(await view([url, '--no-config', '--exclude', '**']), /^Cloning https:[^]*^Analyzing [a-f0-9]{7}\.$/m);
    assert.equal(await readFile(gitLog, 'utf8'), 'clone\n');
    assert.doesNotMatch(await view([url, '--no-config', '--exclude', '**']), /Analyzing/);
    assert.doesNotMatch(await view(['view', url, '--no-config']), /Analyzing/);
    const { stdout } = await exec(process.execPath, [main, '-C', url, 'history'], { cwd: root, env });
    assert.equal(JSON.parse(stdout).inspections.length, 1);
    // Only the second analysis updates the clone: view and history read what is saved and need no network.
    // Git 2.48 and later update the remote default branch during that fetch; older Git asks again with set-head.
    const [major = 0, minor = 0] = /(\d+)\.(\d+)/.exec(execFileSync(gitExecutable(), ['version'], { encoding: 'utf8' }))!.slice(1).map(Number);
    const followsHead = major > 2 || (major === 2 && minor >= 48);
    assert.equal(await readFile(gitLog, 'utf8'), 'clone\nfetch\n' + (followsHead ? '' : 'set-head\n'));
    await assert.rejects(exec(process.execPath, [main, url, '--working-tree'], { cwd: root, env }), /not an option of TARGET/);
    await assert.rejects(exec(process.execPath, [main, 'report', '--repo', url, 'json=../outside.json'], { cwd: root, env }),
      /paths must stay inside the repository/);
    await symlink(join(cache, 'repos', 'github.com', 'google', 'zx'), join(root, 'analyze'));
    assert.match(await view(['./analyze', '--no-config'], false), /^Serving /m);

    const broad = JSON.stringify({ exclude: ['packages'] });
    const narrow = JSON.stringify({ exclude: ['packages', 'scripts'] });
    const sha = execFileSync(gitExecutable(), ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const inspectedPath = 'scripts/package-readmes.mjs';
    async function report(store: string) {
      const shown = await exec(process.execPath, [main, 'show', '--repo', url, '--store', store, sha], { cwd: root, env });
      return JSON.parse(shown.stdout);
    }

    const shortcutStore = join(root, 'shortcut');
    const shortcut = (config: string) => view([url, 'HEAD~1..HEAD', '--config', config, '--store', shortcutStore]);
    assert.match(await shortcut(broad), /analyzed/);
    const before = await report(shortcutStore);
    assert.ok(before.measurements.some((row: { path?: string }) => row.path === inspectedPath));
    assert.match(await shortcut(narrow), /analyzed/);
    const after = await report(shortcutStore);
    assert.deepEqual(after.appliedConfig.source.excludedPaths, ['packages', 'scripts']);
    assert.notEqual(after.appliedConfig.inspectionKey, before.appliedConfig.inspectionKey);
    assert.ok(!after.measurements.some((row: { path?: string }) => row.path === inspectedPath));
    assert.match(await shortcut(narrow), /skipped/);

    const analyzeStore = join(root, 'explicit');
    const explicit = [main, 'analyze', sha, '--repo', url, '--store', analyzeStore, '--config', narrow, '--skip-saved'];
    const analyzed = await exec(process.execPath, explicit, { cwd: root, env });
    assert.equal(JSON.parse(analyzed.stdout).skipped, undefined);
    const fresh = await report(analyzeStore);
    assert.deepEqual(fresh.appliedConfig.source.excludedPaths, ['packages', 'scripts']);
    assert.equal(fresh.appliedConfig.inspectionKey, after.appliedConfig.inspectionKey);
    assert.ok(!fresh.measurements.some((row: { path?: string }) => row.path === inspectedPath));

    // Replacing an LCOV file in place invalidates a hit. Identical bytes can be reused.
    const input = join(root, 'coverage.lcov');
    const scanner = join(root, 'lint.json');
    const sbom = join(root, 'sbom.json');
    const siblingPath = 'scripts/generate-language-catalog.mjs';
    const lcov = (hits: number) => writeFile(input, [inspectedPath, siblingPath]
      .map(path => `SF:${path}\nDA:4,${hits}\nLF:1\nLH:${hits}\nend_of_record\n`).join(''));
    await writeFile(scanner, JSON.stringify([inspectedPath, siblingPath].map(filePath => ({ filePath,
      messages: [{ ruleId: 'fixture', severity: 1, line: 1, message: 'Fixture issue' }] }))));
    await writeFile(sbom, JSON.stringify({ bomFormat: 'CycloneDX', specVersion: '1.6',
      components: [{ name: 'fixture-inventory', version: '1', licenses: [{ expression: 'BUSL-1.1' }] }] }));
    const opts = ['--repo', repository, '--store', analyzeStore, '--skip-saved'];
    const args = [main, 'analyze', sha, ...opts, '--config', broad, '--import', 'lcov=' + input,
      '--import', 'eslint=' + scanner, '--import', 'cyclonedx=' + sbom];
    async function run(...cli: string[]) {
      return JSON.parse((await exec(process.execPath, cli, { cwd: root, env })).stdout);
    }
    await lcov(0);
    assert.equal((await run(...args)).skipped, undefined);
    assert.equal((await run(...args)).skipped, true);
    await lcov(1);
    assert.equal((await run(...args)).skipped, undefined);
    const withImport = await report(analyzeStore);
    assert.ok(withImport.appliedConfig.coverage.inputDigest);
    const priorCoverage = withImport.measurements.filter((row: { definition: string }) => row.definition.includes('lcov'));
    assert.ok(priorCoverage.some((row: { path?: string; value: number }) => row.path === inspectedPath && row.value === 1));
    const narrower = JSON.stringify({ exclude: ['packages', siblingPath] });
    const ranged = [main, 'analyze', 'HEAD~1..HEAD', ...opts, '--config', narrower];
    assert.deepEqual((await run(...ranged)).analyzed, [sha]);
    const carried = await report(analyzeStore);
    assert.deepEqual(carried.appliedConfig.carriedImports,
      { from: withImport.generatedAt, coverage: true, findings: true, sbom: true });
    assert.equal(carried.appliedConfig.coverage.inputDigest, withImport.appliedConfig.coverage.inputDigest);
    const carriedCoverage = carried.measurements.filter((row: { definition: string }) => row.definition.includes('lcov'));
    assert.deepEqual(carriedCoverage.filter((row: { path?: string }) => row.path !== undefined),
      priorCoverage.filter((row: { path?: string }) => row.path !== undefined && row.path !== siblingPath));
    const total = carriedCoverage.find((row: { definition: string; target: string }) =>
      row.definition === 'repometry.lcov-line-coverage/v1' && row.target === 'repository');
    assert.deepEqual([total.covered, total.total, total.value], [1, 1, 1]);
    assert.deepEqual(carried.findings.filter((row: { tool: string }) => row.tool === 'eslint').map((row: { path?: string }) => row.path), [inspectedPath]);
    assert.ok(carried.findings.some((row: { anchor?: string }) => row.anchor === 'fixture-inventory'));
    assert.deepEqual((await run(...ranged)).skipped, [sha]);

    assert.deepEqual((await run(main, 'analyze', 'HEAD~1..HEAD', ...opts, '--config', broad)).analyzed, [sha]);
    const restored = await report(analyzeStore);
    assert.deepEqual(restored.measurements.filter((row: { definition: string }) => row.definition.includes('lcov')), priorCoverage);
    assert.ok(restored.findings.some((row: { tool: string; path?: string }) => row.tool === 'eslint' && row.path === siblingPath));
    assert.equal((await run(...args)).skipped, undefined);
    assert.equal((await run(...args)).skipped, true);
  });

test('Git idle limits stop a silent child and keep a child that reports progress', { skip: process.platform === 'win32' }, async t => {
  const root = await fixture(t);
  const shim = join(root, 'git');
  await writeFile(shim, `#!/usr/bin/env node
const mode = process.argv.at(-1);
if (mode === 'silent') setInterval(() => {}, 1_000);
else {
  let ticks = 0;
  process.stdout.write('start');
  const timer = setInterval(() => {
    process.stdout.write('.');
    if (++ticks === 4) clearInterval(timer);
  }, 700);
}
`, { mode: 0o755 });
  const previous = process.env.PATH;
  t.after(() => { if (previous === undefined) delete process.env.PATH; else process.env.PATH = previous; });
  process.env.PATH = root + delimiter + (previous ?? '');
  const [silent, live] = await Promise.allSettled([runGit(root, ['silent'], undefined, 225), runGit(root, ['live'], undefined, 2000)]);
  assert.equal(silent.status, 'rejected');
  if (silent.status === 'rejected') assert.match(silent.reason.message, /made no progress/);
  assert.deepEqual(live, { status: 'fulfilled', value: 'start....' });
});

test('a range in a blobless clone fetches every missing object in one request', async t => {
  const root = await fixture(t);
  const source = join(root, 'source');
  const run = (cwd: string, ...args: string[]) => exec(gitExecutable(), args, { cwd }).then(({ stdout }) => stdout);
  await mkdir(source);
  await run(source, 'init', '-q');
  await run(source, 'config', 'uploadpack.allowFilter', 'true');
  await run(source, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  for (const index of [1, 2, 3]) {
    await writeFile(join(source, 'file.txt'), `version ${index}\n`);
    await writeFile(join(source, `added-${index}.txt`), `${index}\n`);
    await run(source, 'add', '.');
    await run(source, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', `commit ${index}`);
  }
  const clone = join(root, 'clone');
  await run(root, 'clone', '-q', '--filter=blob:none', '--no-checkout', 'file://' + source, clone);
  const commits = (await run(clone, 'rev-list', '--reverse', 'origin/HEAD')).split('\n').filter(Boolean);
  const missing = async () => (await run(clone, 'rev-list', '--objects', '--missing=print', ...commits)).split('\n').filter(line => line.startsWith('?')).length;
  assert.equal(await missing(), 6);
  const calls: string[] = [];
  const git: RemoteGit = async (cwd, args, input) => {
    calls.push(args.includes('fetch') ? 'fetch' : args[0]!);
    const child = execFile(gitExecutable(), [...args], { cwd, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
    child.stdin?.end(input);
    let stdout = '';
    child.stdout?.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    const [code] = await once(child, 'close');
    assert.equal(code, 0);
    return stdout;
  };
  await prefetchCommits(clone, commits, git);
  assert.deepEqual(calls, ['config', 'config', 'rev-list', 'fetch']);
  assert.equal(await missing(), 0);
  await prefetchCommits(clone, commits, git);
  assert.deepEqual(calls, ['config', 'config', 'rev-list', 'fetch', 'config', 'config', 'rev-list']);
  // A full clone has nothing to fetch and is not even listed.
  await prefetchCommits(source, commits, git);
  assert.deepEqual(calls.slice(7), ['config', 'config']);
});

test('Git 2.48 and later update the remote default branch in the fetch, so no second request follows', async t => {
  const root = await fixture(t);
  const address = parseRepositoryUrl('https://github.com/google/zx.git')!;
  const calls: string[][] = [];
  const git: RemoteGit = async (_cwd, args) => {
    calls.push([...args]);
    if (args[0] === 'clone') await mkdir(join(args.at(-1)!, '.git'), { recursive: true });
    if (args[0] === 'version') return 'git version 2.56.0\n';
    if (args[0] === 'config' && args[1] === '--local') return 'https://github.com/google/zx.git\n';
    if (args[0] === 'symbolic-ref') return 'refs/remotes/origin/main\n';
    return '';
  };
  await withCachedRepository(root, address, async () => {}, git);
  await withCachedRepository(root, address, async () => {}, git);
  assert.ok(calls.some(args => args.join(' ') === '-c remote.origin.followRemoteHEAD=always fetch --progress --prune --no-recurse-submodules origin'));
  assert.equal(calls.some(args => args.includes('set-head')), false);
});

test('a prefetch that stalls fails the analysis, and any other prefetch failure leaves the object-by-object fallback', { skip: process.platform === 'win32' }, async t => {
  const root = await fixture(t);
  t.mock.method(process.stderr, 'write', () => true);
  const missing = '?' + 'a'.repeat(40);
  const fetching = (fetch: (cwd: string) => Promise<string>): RemoteGit => async (cwd, args) => {
    if (args[0] === 'config') return args.includes('extensions.partialClone') ? 'origin\n' : '';
    if (args[0] === 'rev-list') return missing + '\n';
    return args.includes('fetch') ? fetch(cwd) : '';
  };
  await prefetchCommits(root, ['b'.repeat(40)], fetching(() => Promise.reject(new Error('fetch refused'))));
  await assert.rejects(prefetchCommits(root, ['b'.repeat(40)], fetching(cwd => runGit(cwd, ['-c', 'alias.stall=!sleep 2', 'stall'], undefined, 100))),
    /Git made no progress for 0\.1 s/);
});

test('a Git failure while preparing the cache names the repository, and any other failure is passed on as it is', async t => {
  const root = await fixture(t);
  t.mock.method(process.stderr, 'write', () => true);
  const failing = (error: Error): RemoteGit => async () => { throw error; };
  const failure = Object.assign(new Error('git clone exited with 128'), { cmd: 'git', code: 128 });
  await assert.rejects(withCachedRepository(root, address, async () => {}, failing(failure)), (error: Error) => {
    assert.equal(error.message, 'Git could not prepare github.com/google/zx. Check access and the remote default branch.');
    assert.equal(error.cause, failure);
    return true;
  });
  const other = new Error('disk is full');
  await assert.rejects(withCachedRepository(root, address, async () => {}, failing(other)), error => error === other);
});

test('a checkout disables every configured filter, and a Git that finds none is not a failure', async t => {
  const root = await fixture(t);
  t.mock.method(process.stderr, 'write', () => true);
  let filters: () => string = () => '';
  const checkouts: string[][] = [];
  const git: RemoteGit = async (_cwd, args) => {
    if (args[0] === 'clone') await mkdir(join(args.at(-1)!, '.git'), { recursive: true });
    if (args[0] === 'symbolic-ref') return 'refs/remotes/origin/main\n';
    if (args.includes('--get-regexp')) return filters();
    if (args.includes('checkout')) checkouts.push([...args]);
    return '';
  };
  const code = (value: number) => () => { throw Object.assign(new Error('exit'), { code: value }); };
  filters = code(1);
  await withCachedRepository(root, address, async () => {}, git);
  assert.deepEqual(checkouts.at(-1)?.slice(0, 2), ['-c', 'submodule.recurse=false']);
  filters = () => 'filter.lfs.smudge\0filter.lfs.clean\0filter.lfs.process\0filter.other.required\0';
  await withCachedRepository(root, address, async () => {}, git);
  assert.deepEqual(checkouts.at(-1)?.slice(0, 16), ['-c', 'filter.lfs.process=', '-c', 'filter.lfs.smudge=', '-c', 'filter.lfs.clean=', '-c', 'filter.lfs.required=false',
    '-c', 'filter.other.process=', '-c', 'filter.other.smudge=', '-c', 'filter.other.clean=', '-c', 'filter.other.required=false']);
  filters = code(128);
  await assert.rejects(withCachedRepository(root, address, async () => {}, git), error => (error as { code?: number }).code === 128);
});

test('a cache path that cannot be inspected is an error and not an absent clone', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async t => {
  const root = await fixture(t);
  t.mock.method(process.stderr, 'write', () => true);
  const host = join(root, 'repos', 'github.com');
  await mkdir(host, { recursive: true });
  await chmod(host, 0);
  const git: RemoteGit = async () => assert.fail('Git must not run');
  try {
    await assert.rejects(withCachedRepository(root, address, async () => {}, git), { code: 'EACCES', syscall: 'lstat' });
  } finally {
    await chmod(host, 0o755);
  }
});
