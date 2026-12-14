import { diagnosticLine } from '@repometry/core/internal/model/diagnostic-text.js';
import type { Distribution } from '../compose/distribution.js';
import { withRemoteGit } from '../api/git/remote-environment.js';
import { loadConfig } from './config.js';
import { fileThreads, inspectCommits, rangeInspector } from './range-inspection.js';
import type { CommitOutcome, RangeMessage, RangeReply } from './range-inspection.js';
import { preferWasmBaseline } from './wasm-tiering.js';

preferWasmBaseline();

let stopped = false;
let started = false;
// The coordinator answers each reply with the next commit and its file threads, or with undefined when this worker's work is done.
type Assignment = { readonly commit: string; readonly threads: number };
const inbox: (Assignment | undefined)[] = [];
let deliver: ((assignment: Assignment | undefined) => void) | undefined;
let threads = 1;
const stop = () => { stopped = true; };
process.on('SIGINT', stop);
process.on('disconnect', () => {
  stop();
  receive(undefined);
});
process.on('message', (message: RangeMessage) => {
  switch (message.kind) {
    case 'stop': stop(); break;
    case 'commit': receive(message); break;
    case 'done': receive(undefined); break;
    case 'start':
      if (started) break;
      started = true;
      void withRemoteGit(message.configuration.remote === true, () => run(message));
  }
});

function receive(assignment: Assignment | undefined): void {
  if (deliver === undefined) {
    inbox.push(assignment);
    return;
  }
  const resolve = deliver;
  deliver = undefined;
  resolve(assignment);
}

function nextAssignment(): Promise<Assignment | undefined> {
  if (inbox.length > 0) return Promise.resolve(inbox.shift());
  return new Promise(resolve => { deliver = resolve; });
}

async function* assigned(first: Assignment): AsyncGenerator<string> {
  for (let next: Assignment | undefined = first; next !== undefined; next = await nextAssignment()) {
    threads = next.threads;
    yield next.commit;
  }
}

async function run({ commit, threads: first, inspection, configuration }: Extract<RangeMessage, { kind: 'start' }>): Promise<void> {
  try {
    const { value, root, file, distributionModule, untrusted, remote } = configuration;
    const distribution = distributionModule === undefined ? undefined
      : (await import(distributionModule) as { default: Distribution }).default;
    const config = await loadConfig(value, { root, file, distribution, remote: untrusted, clone: remote });
    const inspectCommit = rangeInspector(inspection, config, () => fileThreads(configuration, threads, distribution));
    await inspectCommits(assigned({ commit, threads: first }), inspectCommit, () => stopped, send);
  } catch (error) {
    process.stderr.write('repometry: ' + diagnosticLine(error instanceof Error ? error.message : String(error)) + '\n');
    process.exitCode = 1;
  } finally {
    if (process.connected) process.disconnect!();
  }
}

function send(outcome: CommitOutcome): Promise<void> {
  if (!process.connected) return Promise.resolve();
  // ru_maxrss is reported in KiB on every platform.
  const reply: RangeReply = { outcome, peak: process.resourceUsage().maxRSS * 1024, current: process.memoryUsage.rss() };
  return new Promise((resolve, reject) => {
    process.send!(reply, error => error ? reject(error) : resolve());
  });
}
