import { posix } from 'node:path';
import { comparePaths } from '@repometry/core/internal/model/snapshot.js';
import { readXml } from '@repometry/core/internal/model/xml.js';
import { maxBranches, mergeLine, renderCoverage } from './coverage-lcov.js';
import type { Method, Records } from './coverage-lcov.js';
import type { CoverageSource } from './go-cover.js';

type Invalid = (line: number, reason: string) => never;

export function jacocoToLcov(text: string, input: string, { snapshot }: CoverageSource): string {
  const invalid: Invalid = (line, reason) => { throw new Error('Invalid JaCoCo report ' + input + ' at line ' + line + ': ' + reason); };
  const known = new Set([...snapshot.files.map(file => file.path), ...(snapshot.generatedExcluded ?? []),
    ...(snapshot.inventory?.map(file => file.path) ?? [])]);
  const byName = new Map<string, string[]>();
  for (const path of known) {
    const name = posix.basename(path);
    const candidates = byName.get(name) ?? [];
    candidates.push(path);
    byName.set(name, candidates);
  }
  const files = new Map<string, Records>();
  const resolved = new Map<string, Records>();
  const methods = new WeakMap<Records, Map<string, Method>>();
  let directory: string | undefined;
  let sourceFile: Records | undefined;
  let owner: { name: string; source?: Records } | undefined;
  let method: { key: string; number: number } | undefined;
  let branches = 0;

  function source(name: string | undefined, line: number): Records {
    if (!name || name.includes('/') || !pathComponent(name)) invalid(line, 'source filename must be a basename');
    const relative = directory ? directory + '/' + name : name;
    const saved = resolved.get(relative);
    if (saved) return saved;
    const matches = byName.get(name)?.filter(path => path === relative || path.endsWith('/' + relative)) ?? [];
    if (matches.length > 1) invalid(line, 'ambiguous source ' + JSON.stringify(relative) + ': ' + matches.sort(comparePaths).join(', '));
    const path = matches[0] ?? relative;
    if (/[\r\n\0]/.test(path)) invalid(line, 'source path contains a line break or NUL');
    const file = files.get(path) ?? { lines: new Map(), methods: [] };
    files.set(path, file);
    resolved.set(relative, file);
    return file;
  }

  function recordMethod(file: Records, key: string, number: number, attributes: ReadonlyMap<string, string>, line: number): void {
    const covered = count(attributes, 'covered', line, invalid, true);
    count(attributes, 'missed', line, invalid, true);
    const byKey = methods.get(file) ?? new Map<string, Method>();
    methods.set(file, byKey);
    const previous = byKey.get(key);
    if (previous?.first && previous.first.number !== number) invalid(line, 'conflicting source lines for method ' + key);
    const hits = Number(covered > 0 || (previous?.first?.hits ?? 0) > 0);
    const record = previous ?? { key };
    record.first = { number, hits };
    if (!previous) file.methods.push(record);
    byKey.set(key, record);
  }

  function recordSourceLine(file: Records, attributes: ReadonlyMap<string, string>, line: number): void {
    const number = count(attributes, 'nr', line, invalid, true);
    if (!number) invalid(line, 'nr must be a positive integer');
    const missed = count(attributes, 'mi', line, invalid);
    const covered = count(attributes, 'ci', line, invalid);
    const coveredBranches = count(attributes, 'cb', line, invalid);
    const total = count(attributes, 'mb', line, invalid) + coveredBranches;
    branches += total;
    if (branches > maxBranches) invalid(line, 'too many branches');
    // Instruction counts indicate whether the line ran, not how many times it ran.
    if (missed || covered || total) mergeLine(file, { number, hits: Number(covered > 0),
      branches: total ? { covered: coveredBranches, total } : undefined });
  }

  function readClass(attributes: ReadonlyMap<string, string>, line: number) {
    const name = methodPart(attributes.get('name'), 'class name', line, invalid);
    const filename = attributes.get('sourcefilename');
    return { name, source: filename === undefined ? undefined : source(filename, line) };
  }

  function readMethod(ownerName: string, attributes: ReadonlyMap<string, string>, line: number) {
    const key = ownerName + '.' + methodPart(attributes.get('name'), 'method name', line, invalid)
      + methodPart(attributes.get('desc'), 'method descriptor', line, invalid);
    return { key, number: count(attributes, 'line', line, invalid) };
  }

  readXml(text, 'report', invalid, {
    open(name, attributes, parents, line) {
      const parent = parents.at(-1);
      if (name === 'package') {
        directory = packageDirectory(attributes, parents, line, invalid) ?? directory;
        return;
      }
      if (directory === undefined) return;
      if (name === 'sourcefile' && parent === 'package') sourceFile = source(attributes.get('name'), line);
      if (name === 'class' && parent === 'package') owner = readClass(attributes, line);
      if (name === 'method' && parent === 'class' && owner?.source) method = readMethod(owner.name, attributes, line);
      if (name === 'counter' && parent === 'method' && attributes.get('type') === 'METHOD' && owner?.source && method?.number) {
        const { key, number } = method;
        recordMethod(owner.source, key, number, attributes, line);
      }
      if (name === 'line' && parent === 'sourcefile' && sourceFile) {
        recordSourceLine(sourceFile, attributes, line);
      }
    },
    close(name) {
      if (name === 'package') directory = undefined;
      if (name === 'class') owner = undefined;
      if (name === 'sourcefile') sourceFile = undefined;
      if (name === 'method') method = undefined;
    },
    text() {},
  });
  return renderCoverage(files);
}

function packageDirectory(attributes: ReadonlyMap<string, string>, parents: readonly string[], line: number, invalid: Invalid) {
  const parent = parents.at(-1);
  if (parent !== 'report' && parent !== 'group') return undefined;
  if (!parents.slice(1).every(tag => tag === 'group')) return undefined;
  const path = attributes.get('name');
  if (path === undefined || path !== '' && !path.split('/').every(pathComponent)) invalid(line, 'invalid package path');
  return path;
}

function pathComponent(value: string): boolean {
  return value !== '' && value !== '.' && value !== '..' && !/[\\:\r\n\0]/.test(value);
}

function methodPart(value: string | undefined, name: string, line: number, invalid: Invalid): string {
  if (!value || /[\r\n\0]/.test(value)) invalid(line, 'invalid ' + name);
  return value;
}

function count(attributes: ReadonlyMap<string, string>, name: string, line: number, invalid: Invalid, required?: true): number {
  const value = attributes.get(name);
  if (value === undefined && !required) return 0;
  const number = Number(value);
  if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(number)) invalid(line, name + ' must be a non-negative integer');
  return number;
}
