import { isRecord } from '@repometry/core/internal/engine/plugin.js';
import { scannerText as text } from '@repometry/core/internal/model/scanner-import.js';

type ObjectValue = Record<string, unknown>;

export function range(first: unknown, last: unknown): { line?: number; endLine?: number } {
  if (!safeIndex(first) || first === 0) return {};
  return { line: first, endLine: safeIndex(last) && last >= first ? last : first };
}

export function requiredText(value: unknown): string {
  const result = text(value);
  if (result === undefined) throw new Error('Invalid scanner field');
  return result;
}

export function object(value: unknown): ObjectValue {
  if (!isRecord(value)) throw new Error('Expected scanner object');
  return value;
}

export function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('Expected scanner array');
  return value;
}

export function optionalArray(value: unknown): unknown[] {
  return value === undefined ? [] : array(value);
}

export function safeIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
