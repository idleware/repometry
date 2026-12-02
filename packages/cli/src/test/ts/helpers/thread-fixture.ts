import { parentPort } from 'node:worker_threads';
import { serveFileThread } from '../../../main/ts/compose/file-threads.js';
import { threadLanguages } from './thread-plugins.js';

// A file thread for tests: it builds the fixture plugins as the test does.
serveFileThread(parentPort!, threadLanguages());
