import type { CoverageInput, FunctionCallCount } from '@repometry/core/internal/inspection-plugin.js';

export function lcovDetails(sourceLines: CoverageInput['sourceLines']) {
  // Branches by line, block and branch. Functions by name and its occurrence in the record: tools such as c8 repeat a
  // name for different functions and list FNDA in FN order.
  const branches = new Map<string, Map<string, number>>();
  const functions = new Map<string, Map<string, number>>();
  const called = new Map<string, Map<string, number>>();
  const occurrences = { declared: new Map<string, number>(), called: new Map<string, number>() };
  const occurrence = (seen: Map<string, number>, name: string) => {
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return `${name}#${count}`;
  };
  return { branches, functions, beginRecord, readDetails, countFunctionCalls };

  function beginRecord(): void {
    occurrences.declared.clear();
    occurrences.called.clear();
  }

  function countFunctionCalls(): Map<string, readonly FunctionCallCount[]> {
    // The declaration map can now hold hit totals. Keep the declared lines for the gutter.
    const functionCalls = new Map<string, readonly FunctionCallCount[]>();
    for (const [path, declarations] of functions) {
      const hits = called.get(path);
      const counts: FunctionCallCount[] = [];
      for (const [key, first] of declarations) {
        const count = hits?.get(key);
        declarations.set(key, count ?? 0);
        if (count !== undefined && first <= sourceLines.get(path)!) counts.push([first, count]);
      }
      if (counts.length) functionCalls.set(path, counts.sort(([left], [right]) => left - right));
    }
    return functionCalls;
  }

  function readDetails(path: string, line: string, record: number): void {
    const branch = /^BRDA:([1-9]\d*),([^,]+),([^,]+),(\d+|-)$/.exec(line);
    if (branch) {
      addHits(fileRecords(branches, path), `${branch[1]},${branch[2]},${branch[3]}`, branch[4] === '-' ? 0 : Number(branch[4]), record);
      return;
    }
    const declaration = /^FN:([1-9]\d*)(?:,[1-9]\d*)?,(.+)$/.exec(line);
    if (declaration) {
      const number = Number(declaration[1]);
      if (!Number.isSafeInteger(number)) throw new Error(`Invalid LCOV function line at line ${record}`);
      const records = fileRecords(functions, path);
      const key = occurrence(occurrences.declared, declaration[2]!);
      if (!records.has(key)) records.set(key, number);
      return;
    }
    const call = /^FNDA:(\d+),(.+)$/.exec(line);
    if (!call) throw new Error(`Invalid LCOV data at line ${record}`);
    addHits(fileRecords(called, path), occurrence(occurrences.called, call[2]!), Number(call[1]), record);
  }
}

export function fileRecords<Key>(files: Map<string, Map<Key, number>>, path: string): Map<Key, number> {
  const existing = files.get(path);
  if (existing) return existing;
  const records = new Map<Key, number>();
  files.set(path, records);
  return records;
}

export function addHits<Key>(hits: Map<Key, number>, key: Key, count: number, record: number): void {
  const total = (hits.get(key) ?? 0) + count;
  if (!Number.isSafeInteger(total)) throw new Error(`LCOV hit count exceeds the supported integer range at line ${record}`);
  hits.set(key, total);
}
