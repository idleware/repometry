import type { Dependency } from './dependencies.js';

export type JsonPath = readonly (string | number)[];
export type Positioned = Omit<Dependency, 'line' | 'endLine'> & { readonly at: JsonPath };

export function entries(value: unknown, name: string): readonly unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(name + ' must be an array');
  return value;
}

export function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
