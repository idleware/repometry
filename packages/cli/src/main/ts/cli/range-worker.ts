import type { Distribution } from '../compose/distribution.js';
import { loadConfig } from './config.js';
import { RangeAdvisoryClient } from './range-advisories.js';
import { inspectCommits, rangeInspector } from './range-inspection.js';
import type { RangeMessage, RangeReply } from './range-inspection.js';

let stopped = false;
let started = false;
const lookup = new RangeAdvisoryClient(send);
const stop = () => { stopped = true; };
process.on('SIGINT', stop);
process.on('disconnect', () => {
  stop();
  lookup.disconnect();
});
process.on('message', (message: RangeMessage) => {
  if (message.kind === 'stop') stop();
  else if (message.kind === 'advisory-response') lookup.receive(message);
  else if (!started) {
    started = true;
    void run(message);
  }
});

async function run({ commits, inspection, configuration }: Extract<RangeMessage, { kind: 'start' }>): Promise<void> {
  try {
    const { value, root, file, distributionModule } = configuration;
    const distribution = distributionModule === undefined ? undefined
      : (await import(distributionModule) as { default: Distribution }).default;
    const config = await loadConfig(value, root, file, false, distribution);
    await inspectCommits(commits, rangeInspector(inspection, config, lookup), () => stopped, send);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  } finally {
    if (process.connected) process.disconnect!();
  }
}

function send(outcome: RangeReply): Promise<void> {
  if (!process.connected) return 'kind' in outcome ? Promise.reject(new Error('Advisory coordinator disconnected')) : Promise.resolve();
  return new Promise((resolve, reject) => {
    process.send!(outcome, error => error ? reject(error) : resolve());
  });
}
