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
