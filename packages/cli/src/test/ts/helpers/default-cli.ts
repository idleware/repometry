import { runCli } from '../../../main/ts/cli/run.js';
import { defaultDistribution } from './wasm-plugin.js';

await runCli({ name: 'repometry', distribution: defaultDistribution });
