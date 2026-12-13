import type { DataContract } from '../engine/plugin.js';
import { isRecord } from './plugin-data.js';

export interface Candidate {
  readonly start: number;
  readonly end: number;
  readonly line: number;
  readonly endLine: number;
  readonly codeLines: number;
  readonly nodes: number;
  readonly exact: string;
  readonly similar: string;
}

export interface CloneSource {
  readonly path: string;
  readonly scheme?: string;
  readonly codeLines: readonly number[];
  readonly candidates: readonly Candidate[];
}

function isCandidate(value: unknown): value is Candidate {
  if (!isRecord(value) || !isCount(value.start) || !isCount(value.end) || value.start >= value.end) return false;
  if (!isCount(value.line) || value.line === 0 || !isCount(value.endLine) || value.endLine < value.line) return false;
  return isCount(value.codeLines) && isCount(value.nodes) && typeof value.exact === 'string' && typeof value.similar === 'string';
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isCloneSource(value: unknown): value is CloneSource {
  if (!isRecord(value) || typeof value.path !== 'string' || !Array.isArray(value.codeLines)) return false;
  if (value.scheme !== undefined && (typeof value.scheme !== 'string' || !value.scheme.length)) return false;
  return value.codeLines.every((line: unknown, index, lines) => isCount(line) && line > (lines[index - 1] ?? 0))
    && Array.isArray(value.candidates) && value.candidates.every(isCandidate);
}

export const cloneSources: DataContract<readonly CloneSource[]> = {
  id: 'repometry.clone-sources/v1',
  accepts: (value): value is readonly CloneSource[] => Array.isArray(value) && value.every(isCloneSource),
};
