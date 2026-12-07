import { count } from './progress.js';
import type { Diagnostic } from './report.js';

export function diagnosticLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ');
}

/** The diagnostics worth telling: an operation blocked by a failure on the same file adds nothing to that failure. */
export function diagnosticCauses<T extends Pick<Diagnostic, 'state' | 'path'>>(diagnostics: readonly T[]): T[] {
  const broken = new Set(diagnostics.filter(item => item.state === 'failed' && item.path !== undefined).map(item => item.path));
  return diagnostics.filter(item => item.state !== 'blocked' || item.path === undefined || !broken.has(item.path));
}

/** Items that share a key, in the order the keys first appear: the first item of each group and the group's size. */
export function groupDiagnostics<T>(items: readonly T[], key: (item: T) => string): { first: T; size: number }[] {
  const groups = new Map<string, { first: T; size: number }>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.size++;
    else groups.set(key(item), { first: item, size: 1 });
  }
  return [...groups.values()];
}

/** Why a run is partial: one line per operation and message, with the number of files and the first of them. */
export function partialReasons(diagnostics: readonly Diagnostic[], shown = 10): string[] {
  const unique = new Map(diagnosticCauses(diagnostics).map(item => [JSON.stringify([item.operation, item.message, item.path]), item]));
  const lines = groupDiagnostics([...unique.values()], ({ operation, message }) => JSON.stringify([operation, message]))
    .map(({ first: { operation, message, path }, size }) => diagnosticLine(`Partial: ${operation}${size > 1
      ? ` on ${count(size)} files${path === undefined ? '' : `, first ${path}`}` : path === undefined ? '' : ` on ${path}`}: ${message}`));
  return lines.length > shown ? [...lines.slice(0, shown), `Partial: ${count(lines.length - shown)} more reasons; repometry show lists them all.`] : lines;
}
