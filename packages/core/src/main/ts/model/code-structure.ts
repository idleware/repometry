import { isRecord } from './plugin-data.js';
import type { DataContract } from '../engine/plugin.js';
import { isCloneSource } from './clone-source.js';
import type { CloneSource } from './clone-source.js';
import { isMergedLineRanges } from './source.js';
import type { SourceLineRange } from './source.js';

const structuralCheckIds = [
  'function-parameters', 'return-statements', 'boolean-logic', 'nested-control-flow',
  'function-complexity', 'file-complexity',
] as const;

export type StructuralCheck = typeof structuralCheckIds[number];

export const structureMeasures = ['functions', 'cyclomaticComplexity', 'cognitiveComplexity', 'classes',
  'commentLines', 'codeLines', 'duplication', 'structuralRules'] as const;

export type StructureMeasure = typeof structureMeasures[number];

// The CLI and a separately installed parser can load different instances of this package.
// The operation cache excludes symbol-keyed data, so the transient marker never lands on disk.
export const recoveredSyntax = Symbol.for('repometry.internal.recovered-syntax');

export interface RecoveryDetails {
  readonly reason: string;
  readonly location: string;
  readonly omitted: number;
  readonly omittedCountIncomplete?: true;
}

export interface FunctionComplexity {
  /** Functions without a name omit this field. Reports display them as (anonymous). */
  readonly name?: string;
  readonly line?: number;
  readonly column?: number;
  readonly value: number;
}

export interface StructuralObservation {
  readonly rule: StructuralCheck;
  readonly value: number;
  readonly label: string;
  readonly line?: number;
  readonly endLine?: number;
  /** The qualified name of the function the observation is about or sits in. File and module observations omit it. */
  readonly anchor?: string;
}

export interface CodeStructure {
  readonly [recoveredSyntax]?: RecoveryDetails;
  readonly path: string;
  readonly lines: number;
  readonly functions?: number;
  readonly classes?: number;
  /** Named or unnamed declarations counted by the language provider. */
  readonly declarations?: number;
  readonly cognitiveComplexity?: number;
  readonly commentLines?: number;
  readonly cyclomaticFunctions?: readonly FunctionComplexity[];
  readonly cognitiveFunctions?: readonly FunctionComplexity[];
  /** Sorted, merged lines containing code inside a function body. An empty list means the provider found none. */
  readonly functionBodies?: readonly SourceLineRange[];
  readonly observations?: readonly StructuralObservation[];
  readonly codeLines?: readonly number[];
  readonly clones?: CloneSource;
}

const checkIds = new Set<string>(structuralCheckIds);

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPosition(value: unknown): value is number | undefined {
  return value === undefined || (isCount(value) && value > 0);
}

function isFunctionComplexity(value: unknown): value is FunctionComplexity {
  if (!isRecord(value) || (value.name !== undefined && typeof value.name !== 'string')) return false;
  return isCount(value.value) && isPosition(value.line) && isPosition(value.column);
}

function isObservation(value: unknown): value is StructuralObservation {
  return isRecord(value) && typeof value.rule === 'string' && checkIds.has(value.rule) && typeof value.label === 'string'
    && observedAt(value);
}

function observedAt(value: Readonly<Record<string, unknown>>): boolean {
  return isCount(value.value) && isPosition(value.line) && isPosition(value.endLine) && optionalName(value.anchor);
}

function optionalName(value: unknown): boolean {
  return value === undefined || (typeof value === 'string' && value.length > 0);
}

export const codeStructure: DataContract<CodeStructure> = {
  id: 'repometry.code-structure/v1',
  accepts: isCodeStructure,
};

function isCodeStructure(value: unknown): value is CodeStructure {
  if (!isRecord(value) || typeof value.path !== 'string' || !isCount(value.lines)) return false;
  const counts = [value.functions, value.classes, value.declarations, value.cognitiveComplexity, value.commentLines];
  if (!counts.every(count => count === undefined || isCount(count))) return false;
  if (!optionalComplexities(value.cyclomaticFunctions) || !optionalComplexities(value.cognitiveFunctions)) return false;
  return isSourceDetail(value, value.path, value.lines);
}

function optionalComplexities(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every(isFunctionComplexity));
}

function isSourceDetail(value: Readonly<Record<string, unknown>>, path: string, lines: number): boolean {
  if (value.functionBodies !== undefined && (!isMergedLineRanges(value.functionBodies) || (value.functionBodies.at(-1)?.[1] ?? 0) > lines)) return false;
  if (value.observations !== undefined && (!Array.isArray(value.observations) || !value.observations.every(isObservation))) return false;
  if (value.codeLines !== undefined && (!Array.isArray(value.codeLines) || !isCodeLines(value.codeLines, lines))) return false;
  return value.clones === undefined || (isCloneSource(value.clones) && value.clones.path === path);
}

function isCodeLines(lines: readonly unknown[], lastLine: number): boolean {
  let previous = 0;
  for (const line of lines) {
    if (!isCount(line) || line <= previous || line > lastLine) return false;
    previous = line;
  }
  return true;
}

export function structureCodeLines(value: Pick<CodeStructure, 'codeLines' | 'clones'>): readonly number[] | undefined {
  return value.codeLines ?? value.clones?.codeLines;
}

/** A repository provider returns at most one structure per input path. */
export const codeStructures: DataContract<readonly CodeStructure[]> = {
  id: 'repometry.code-structures/v1',
  accepts: (value): value is readonly CodeStructure[] => Array.isArray(value) && value.every(codeStructure.accepts)
    && new Set(value.map(({ path }) => path)).size === value.length,
};

/** The structure measure that rules of a finding category need. Without it, a file skips those rules. */
export const ruleCategoryMeasures: Readonly<Partial<Record<string, StructureMeasure>>> = { structure: 'structuralRules', duplication: 'duplication' };
