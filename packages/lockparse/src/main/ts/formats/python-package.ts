import { createHash } from 'node:crypto';
import { field, object, textField } from './toml-values.js';
import type { TomlValue } from './toml-values.js';

export function pythonName(name: string): string {
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$/.test(name)) throw new Error('Invalid Python package name');
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

export function pypi(name: string, version?: string): string {
  return 'pkg:pypi/' + pythonName(name) + (version === undefined ? '' : '@' + encodeURIComponent(version));
}

export interface PythonRequirement {
  readonly name: string;
  readonly exactVersion?: string;
  readonly source?: string;
  readonly extras?: readonly string[];
}

export function exactPythonVersion(requirement: string | undefined): string | undefined {
  // Bare versions are exact in Poetry's table syntax. Arbitrary constraints and markers remain uninterpreted.
  return /^(?:==\s*)?([0-9][0-9a-zA-Z_.+!-]*)$/i.exec(requirement?.trim() ?? '')?.[1];
}

export function pep508(text: string): PythonRequirement {
  const match = /^([A-Za-z0-9_.-]+)(?:\[([^\]]+)\])?\s*(.*)$/.exec(text.trim());
  if (match === null) throw new Error('Invalid Python requirement');
  const version = match[3]!.split(';', 1)[0]!.trim().replace(/^\((.*)\)$/, '$1');
  const extras = match[2]?.split(',').map(item => pythonName(item.trim())).sort();
  return { name: pythonName(match[1]!), exactVersion: version.startsWith('==') ? exactPythonVersion(version) : undefined,
    ...(extras !== undefined ? { extras } : {}) };
}

export function tableRequirement(name: string, value: TomlValue): PythonRequirement[] {
  const candidates = Array.isArray(value) ? value : [value];
  return candidates.map(spec => ({
    name: pythonName(name),
    exactVersion: exactPythonVersion(typeof spec === 'string' ? spec : textField(spec, 'version')),
    source: textField(spec, 'source'),
  }));
}

export function pypiIds<T>(rows: readonly T[], base: (row: T) => string, evidence: (row: T) => readonly unknown[]): string[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const id = base(row);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const ids = rows.map(row => {
    const id = base(row);
    if (counts.get(id) === 1) return id;
    const fingerprint = createHash('sha256').update(JSON.stringify(evidence(row))).digest('hex');
    return id + '?source_hash=' + fingerprint;
  });
  if (new Set(ids).size !== rows.length) throw new Error('Duplicate Python lock package identity');
  return ids;
}

export function fileDigests(value: TomlValue | undefined): string[] {
  if (!Array.isArray(value)) return [];
  const hashes = new Set<string>();
  for (const item of value) {
    const hash = typeof item === 'string' ? item : textField(item, 'hash');
    if (hash !== undefined && /^[a-z][a-z0-9-]+:[a-f0-9]+$/i.test(hash)) hashes.add(hash);
  }
  return [...hashes];
}

export function tableField(value: TomlValue | undefined, ...keys: string[]) {
  return object(keys.reduce((head, key) => field(head, key), value));
}
