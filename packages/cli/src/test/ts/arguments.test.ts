import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dispatch, flag, option } from '../../main/ts/cli/arguments.js';
import type { Command, Invocation, Shortcut } from '../../main/ts/cli/arguments.js';

function recorder() {
  const calls: { name: string; args: readonly string[]; config?: string; skip: boolean; repo?: string }[] = [];
  const command = (name: string, max: number): Command => ({
    description: name, max,
    options: { config: option('FILE|JSON', 'Config.'), 'skip-saved': flag('Skip.'), repo: option('DIR', 'Repo.', { short: 'C' }) },
    run: (input: Invocation) => { calls.push({ name, args: input.args, config: input.text('config'), skip: input.flag('skip-saved'), repo: input.text('repo') }); },
  });
  const shortcut: Shortcut = { ...command('TARGET', 2), matches: target => target.startsWith('git@') };
  return { calls, commands: { analyze: command('analyze', 1) }, shortcut };
}

test('options may come before the command or the shortcut target', async () => {
  const { calls, commands, shortcut } = recorder();
  const config = '{"plugins": ["@repometry/advisories"]}';
  await dispatch(commands, ['--config', config, 'git@host:a/b.git', 'HEAD~2..HEAD'], '1.0.0', shortcut);
  await dispatch(commands, ['--skip-saved', '--config=x.json', '-C', 'dir', 'analyze', 'HEAD'], '1.0.0', shortcut);
  assert.deepEqual(calls, [
    { name: 'TARGET', args: ['git@host:a/b.git', 'HEAD~2..HEAD'], config, skip: false, repo: undefined },
    { name: 'analyze', args: ['HEAD'], config: 'x.json', skip: true, repo: 'dir' },
  ]);
  await assert.rejects(dispatch(commands, ['--config'], '1.0.0', shortcut), /--config needs a value/);
  await assert.rejects(dispatch(commands, ['--nope', 'analyze'], '1.0.0', shortcut), /--nope is not an option of analyze/);
});

/** What a dispatch writes to standard output, without letting it reach the test runner. */
async function printed(run: () => Promise<number>): Promise<{ status: number; output: string }> {
  const write = process.stdout.write;
  let output = '';
  process.stdout.write = ((chunk: string | Uint8Array) => { output += String(chunk); return true; }) as typeof process.stdout.write;
  try {
    return { status: await run(), output };
  } finally {
    process.stdout.write = write;
  }
}

test('version and help flags after a command are answered before the command runs, and a command may ask for its own help', async () => {
  const { calls, commands, shortcut } = recorder();
  for (const flagName of ['--version', '-V']) {
    assert.deepEqual(await printed(() => dispatch(commands, ['analyze', flagName], '1.2.3', shortcut)), { status: 0, output: '1.2.3\n' });
  }
  for (const flagName of ['--help', '-h']) {
    const { status, output } = await printed(() => dispatch(commands, ['analyze', flagName], '1.2.3', shortcut));
    assert.equal(status, 0);
    assert.match(output, /^Usage: repometry analyze\n\nanalyze\n\n/);
    assert.match(output, /-C, --repo DIR +Repo\./);
    assert.match(output, /--skip-saved +Skip\./);
  }
  const help = await printed(() => dispatch(commands, ['help', 'analyze'], '1.2.3', shortcut));
  assert.match(help.output, /^Usage: repometry analyze\n/);
  assert.deepEqual(calls, []);
});

test('a shortcut target gets its own help under the name TARGET', async () => {
  const { commands, shortcut } = recorder();
  const { output } = await printed(() => dispatch(commands, ['git@host:a/b.git', '--help'], '1.0.0', shortcut));
  assert.match(output, /^Usage: repometry TARGET\n\nTARGET\n/);
});

test('help for a command that does not exist suggests the nearest one', async () => {
  const { commands, shortcut } = recorder();
  await assert.rejects(dispatch(commands, ['help', 'analyse'], '1.0.0', shortcut), { message: 'Unknown command: analyse. Did you mean analyze?' });
  await assert.rejects(dispatch(commands, ['help', 'zzzzzzzz'], '1.0.0', shortcut), { message: 'Unknown command: zzzzzzzz.' });
});

test('too many or too few arguments are answered with the usage of the command', async () => {
  const { calls, commands, shortcut } = recorder();
  commands.analyze = { ...commands.analyze, parameters: '[REVISION]', min: 1 };
  await assert.rejects(dispatch(commands, ['analyze'], '1.0.0', shortcut), { message: 'Usage: repometry analyze [REVISION]' });
  await assert.rejects(dispatch(commands, ['analyze', 'a', 'b'], '1.0.0', shortcut), { message: 'Usage: repometry analyze [REVISION]' });
  await assert.rejects(dispatch(commands, ['git@host:a/b.git', 'a', 'b', 'c'], '1.0.0', shortcut), { message: 'Usage: repometry TARGET' });
  assert.deepEqual(calls, []);
  await dispatch(commands, ['analyze', 'a'], '1.0.0', shortcut);
  assert.equal(calls.length, 1);
});

test('an option placed after the command without its value is an error naming the option, and the exit code of the command is returned', async () => {
  const { commands, shortcut } = recorder();
  await assert.rejects(dispatch(commands, ['analyze', '--config'], '1.0.0', shortcut), { code: 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE', message: /--config/ });
  commands.analyze = { ...commands.analyze, run: () => 3 };
  assert.equal(await dispatch(commands, ['analyze'], '1.0.0', shortcut), 3);
});
