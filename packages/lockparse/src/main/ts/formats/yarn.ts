import { readBerry } from './yarn-berry.js';
import { readClassic } from './yarn-classic.js';
import { finishGraph } from './yarn-graph.js';
import type { LockFormat, LockGraph, LockInput } from '../model.js';

export const yarn: LockFormat = { id: 'yarn', ecosystem: 'npm', files: ['yarn.lock'],
  edges: true, direct: true, licenses: false, integrity: true };

/** Yarn Berry opens with `__metadata`; anything else must be the Yarn 1 text format. */
export function readYarn(input: LockInput): LockGraph {
  const berry = /^__metadata:[ \t]*\r?$/m.test(input.text);
  return finishGraph(berry ? readBerry(input) : readClassic(input));
}
