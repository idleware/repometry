import { parentPort, workerData } from 'node:worker_threads';
import type { Distribution } from '../compose/distribution.js';
import { serveFileThread } from '../compose/file-threads.js';
import { languageRegistry } from '../compose/languages.js';
import { loadConfig } from './config.js';
import type { RangeConfiguration } from './range-inspection.js';

// A thread that inspects files: it loads the configuration's plugins as a range worker does, then runs the files it is sent.

const { value, root, file, distributionModule, untrusted, remote } = workerData as RangeConfiguration;
const distribution = distributionModule === undefined ? undefined
  : (await import(distributionModule) as { default: Distribution }).default;
const config = await loadConfig(value, root, file, false, distribution, { remote: untrusted, clone: remote });
serveFileThread(parentPort!, languageRegistry(config.plugins, config.parsers));
