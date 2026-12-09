import { comparePaths } from '@repometry/core/internal/model/snapshot.js';

export interface Branches { readonly covered: number; readonly total: number }
export interface Line { readonly number: number; readonly hits: number; readonly branches?: Branches }
export interface Method { readonly key: string; first?: Line }
export interface Records { readonly lines: Map<number, Line>; readonly methods: Method[] }

export const maxBranches = 2 ** 24; // An LCOV record uses a Map with at most 2^24 branches.

export function mergeLine(file: Records, line: Line): void {
  const previous = file.lines.get(line.number);
  const before = previous?.branches;
  const next = line.branches;
  const branches = next && (!before || next.total > before.total || (next.total === before.total && next.covered > before.covered))
    ? next : before;
  file.lines.set(line.number, { number: line.number, hits: Math.max(line.hits, previous?.hits ?? 0), branches });
}

export function renderCoverage(files: ReadonlyMap<string, Records>): string {
  const output: string[] = [];
  for (const [path, { lines, methods }] of [...files].sort(([left], [right]) => comparePaths(left, right))) {
    output.push('SF:' + path);
    for (const { key, first } of methods) if (first) output.push('FN:' + first.number + ',' + key, 'FNDA:' + first.hits + ',' + key);
    for (const { number, hits, branches } of [...lines.values()].sort((a, b) => a.number - b.number)) {
      output.push('DA:' + number + ',' + hits);
      if (!branches) continue;
      const prefix = 'BRDA:' + number + ',0,';
      for (let index = 0; index < branches.total; index++) output.push(prefix + index + ',' + Number(index < branches.covered));
    }
    output.push('end_of_record');
  }
  return output.join('\n');
}
