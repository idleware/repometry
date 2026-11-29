import { readPoetryLock } from './poetry-lock.js';
import { pythonGraph } from './python-graph.js';
import { projectFor } from './python-project.js';
import type { LockFormat, LockGraph, LockInput } from '../model.js';

export const poetry: LockFormat = { id: 'poetry', ecosystem: 'pypi', files: ['poetry.lock'],
  edges: true, direct: true, licenses: false, integrity: true };

export function readPoetry(input: LockInput): LockGraph {
  return pythonGraph('poetry', readPoetryLock(input.text), projectFor(input));
}
