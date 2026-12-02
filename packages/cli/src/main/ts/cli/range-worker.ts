import { diagnosticLine } from '@repometry/core/internal/model/diagnostic-text.js';
import type { Distribution } from '../compose/distribution.js';
import { withRemoteGit } from '../api/git/remote-environment.js';
import { loadConfig } from './config.js';
import { inspectCommits, rangeInspector } from './range-inspection.js';
import type { CommitOutcome, RangeMessage } from './range-inspection.js';

let stopped = false;
let started = false;
const stop = () => { stopped = true; };
process.on('SIGINT', stop);
process.on('disconnect', stop);
process.on('message', (message: RangeMessage) => {
  if (message.kind === 'stop') stop();
  else if (!started) {
    started = true;
    void withRemoteGit(message.configuration.remote === true, () => run(message));
  }
});

async function run({ commits, inspection, configuration }: Extract<RangeMessage, { kind: 'start' }>): Promise<void> {
  try {
    const { value, root, file, distributionModule, untrusted, remote } = configuration;
    const distribution = distributionModule === undefined ? undefined
      : (await import(distributionModule) as { default: Distribution }).default;
    const config = await loadConfig(value, root, file, false, distribution, { remote: untrusted, clone: remote });
    await inspectCommits(commits, rangeInspector(inspection, config), () => stopped, send);
  } catch (error) {
    process.stderr.write('repometry: ' + diagnosticLine(error instanceof Error ? error.message : String(error)) + '\n');
    process.exitCode = 1;
  } finally {
    if (process.connected) process.disconnect!();
  }
}

function send(outcome: CommitOutcome): Promise<void> {
  if (!process.connected) return Promise.resolve();
  return new Promise((resolve, reject) => {
    process.send!(outcome, error => error ? reject(error) : resolve());
  });
}
