import { configuredMirror } from './public-registry.js';
import { readLines } from './lines.js';
import type { LockFormat, LockGraph, LockInput, LockPackage, Loss, PackageSource } from '../model.js';

export const dart: LockFormat = { id: 'dart', ecosystem: 'pub', files: ['pubspec.lock'],
  edges: false, direct: true, licenses: false, integrity: true };

const officialRegistry = new Set(['https://pub.dev', 'https://pub.dev/']);
const kinds = new Map<string, PackageSource>([['hosted', 'registry'], ['git', 'git'], ['path', 'path'], ['sdk', 'unknown']]);
const sourceName = /^[A-Za-z_][A-Za-z0-9_]*$/;
const packageVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

interface Row {
  readonly name: string;
  readonly line: number;
  endLine: number;
  readonly details: Map<string, string>;
  readonly description: Map<string, string>;
}

function pair(line: string): [string, string] {
  const match = /^([A-Za-z_][A-Za-z0-9_-]*):(?:[ \t]*(.*))?$/.exec(line);
  if (match === null) throw new Error('Invalid pubspec.lock mapping');
  return [match[1]!, scalar(match[2] ?? '')];
}

function scalar(raw: string): string {
  if (raw.startsWith('"')) {
    const match = /^("(?:[^"\\]|\\.)*")(?:[ \t]+#.*)?$/.exec(raw);
    if (match === null) throw new Error('Invalid quoted pubspec.lock value');
    return JSON.parse(match[1]!) as string;
  }
  if (raw.startsWith("'")) {
    const match = /^('(?:[^']|'')*')(?:[ \t]+#.*)?$/.exec(raw);
    if (match === null) throw new Error('Invalid quoted pubspec.lock value');
    return match[1]!.slice(1, -1).replaceAll("''", "'");
  }
  const plain = raw.replace(/(?:^|\s)#.*$/, '').trimEnd();
  if (/^[&*!>|[\]]/.test(plain)) throw new Error('Unsupported pubspec.lock value');
  return plain;
}

class PackageTable {
  readonly rows = new Map<string, Row>();
  private current?: Row;
  private describing = false;

  record(indent: number, name: string, value: string, line: number): void {
    if (indent === 2) {
      this.start(name, value, line);
      return;
    }
    const row = this.current;
    if (row === undefined) throw new Error('pubspec.lock package section is missing');
    if (indent === 4) {
      this.put(row.details, name, value);
      this.describing = name === 'description' && value === '';
    } else if (indent === 6 && this.describing) {
      this.put(row.description, name, value);
    } else {
      throw new Error('Invalid pubspec.lock package indentation');
    }
    row.endLine = line;
  }

  private start(name: string, value: string, line: number): void {
    if (this.rows.has(name) || !sourceName.test(name) || value !== '') throw new Error('Invalid or duplicate Dart package');
    this.current = { name, line, endLine: line, details: new Map(), description: new Map() };
    this.rows.set(name, this.current);
    this.describing = false;
  }

  private put(fields: Map<string, string>, name: string, value: string): void {
    if (fields.has(name)) throw new Error('Duplicate pubspec.lock field');
    fields.set(name, value);
  }
}

/** Check the top-level `packages` key; true when its entries follow on the next lines. */
function openPackages(found: boolean, value: string): boolean {
  if (found || (value !== '' && value !== '{}')) throw new Error('Invalid pubspec.lock package table');
  return value === '';
}

function packageRows(text: string): Iterable<Row> {
  let found = false;
  let inPackages = false;
  const table = new PackageTable();
  for (const { text: row, offset } of readLines(text)) {
    const value = row.trim();
    if (value === '' || value.startsWith('#')) continue;
    const indent = row.length - row.trimStart().length;
    if (indent === 0) {
      const [name, assigned] = pair(row.trimEnd());
      inPackages = name === 'packages' && openPackages(found, assigned);
      found ||= name === 'packages';
    } else if (inPackages) {
      if (row.startsWith('\t')) throw new Error('Invalid pubspec.lock indentation');
      const [name, assigned] = pair(value);
      table.record(indent, name, assigned, offset + 1);
    }
  }
  if (!found) throw new Error('Missing pubspec.lock package table');
  return table.rows.values();
}

function packageOf({ name, line, endLine, details, description }: Row, input: LockInput): LockPackage {
  const version = details.get('version');
  const source = details.get('source');
  if (!version || !packageVersion.test(version) || !source) throw new Error('Incomplete Dart package record');
  const dependency = details.get('dependency');
  const digest = description.get('sha256');
  const integrity = source === 'hosted' && digest && /^[a-f0-9]{64}$/i.test(digest) ? 'sha256:' + digest : undefined;
  const direct = dependency === 'transitive' ? false : dependency?.startsWith('direct ') ? true : 'unknown';
  return { name, id: 'pkg:pub/' + encodeURIComponent(name) + '@' + encodeURIComponent(version), version,
    source: kinds.get(source) ?? 'unknown', direct, line, endLine, groups: dependency === undefined ? [] : [dependency],
    ...(input.detectPublicRegistry && source === 'hosted' && officialRegistry.has(description.get('url') ?? '') ? { publicRegistry: true as const } : {}),
    ...(source === 'hosted' && configuredMirror(description.get('url'), input.registryMirrors?.pub) ? { mirrorRegistry: true as const } : {}),
    ...(integrity === undefined ? {} : { integrity }) };
}

export function readDart(input: LockInput): LockGraph {
  const packages = Array.from(packageRows(input.text), row => packageOf(row, input));
  const losses: Loss[] = ['edges', 'roots'];
  if (packages.some(pkg => pkg.direct === 'unknown')) losses.push('direct');
  if (packages.some(pkg => pkg.groups.length === 0)) losses.push('groups');
  if (packages.length) losses.push('licenses');
  return { format: 'dart', ecosystem: 'pub', packages, edges: [], roots: [], losses };
}
