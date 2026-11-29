import { readLines } from './lines.js';
import type { LockFormat, LockGraph, LockInput, LockPackage } from '../model.js';

export const gradle: LockFormat = { id: 'gradle', ecosystem: 'maven', files: ['gradle.lockfile', 'buildscript-gradle.lockfile'],
  edges: false, direct: false, licenses: false };

interface GradleEntry {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly line: number;
  readonly groups: Set<string>;
}

const coordinate = /^([^:=\s]+):([^:=\s]+):([^:=\s]+)=(.+)$/;

function groupNames(text: string): string[] {
  if (text === '') return [];
  const groups = text.split(',').map(name => name.trim());
  if (groups.some(name => name === '' || /[\s=:]/.test(name))) throw new Error('Invalid Gradle configuration name');
  return groups;
}

function packageId(group: string, name: string, version: string): string {
  return 'pkg:maven/' + encodeURIComponent(group) + '/' + encodeURIComponent(name) + '@' + encodeURIComponent(version);
}

export function readGradle({ text }: LockInput): LockGraph {
  const rows = new Map<string, GradleEntry>();
  for (const { text: raw, offset } of readLines(text)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (line.startsWith('empty=')) {
      groupNames(line.slice('empty='.length));
      continue;
    }
    const match = coordinate.exec(line);
    if (match === null) throw new Error('Invalid Gradle dependency on line ' + (offset + 1));
    const [, group, name, version, configurations] = match;
    const id = packageId(group!, name!, version!);
    const entry = rows.get(id) ?? { id, name: name!, version: version!, line: offset + 1, groups: new Set<string>() };
    for (const configuration of groupNames(configurations!)) entry.groups.add(configuration);
    rows.set(id, entry);
  }
  const packages = [...rows.values()].map(({ groups, line, ...entry }): LockPackage => ({
    ...entry, line, endLine: line, groups: [...groups], source: 'unknown', direct: 'unknown',
  }));
  return { format: 'gradle', ecosystem: 'maven', packages, edges: [], roots: [],
    losses: ['edges', 'roots', 'direct', 'licenses'] };
}
