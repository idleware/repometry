import { readLines } from './lines.js';
import { configuredMirror, registryHost } from './public-registry.js';
import type { PackageSource } from '../model.js';

const sources = new Map<string, PackageSource>([
  ['GEM', 'registry'], ['GIT', 'git'], ['PATH', 'path'], ['PLUGIN SOURCE', 'unknown'],
]);

interface Coordinate {
  readonly name: string;
  readonly version: string;
  readonly platform?: string;
}

export interface Requirement {
  readonly name: string;
  readonly exactVersion?: string;
}

export interface GemSpec extends Coordinate {
  readonly source: PackageSource;
  readonly line: number;
  endLine: number;
  readonly requirements: Requirement[];
  readonly publicRegistry: boolean;
  readonly mirrorRegistry: boolean;
}

interface Lock {
  readonly specs: GemSpec[];
  readonly checksums: Map<string, string>;
  readonly direct: Requirement[];
  hasDirect: boolean;
  abiChecksums: boolean;
}

const coordinate = /^([A-Za-z0-9_.-]+) \(([0-9]+(?:\.[A-Za-z0-9]+)*)(?:-([A-Za-z0-9_.-]+))?\)(.*)$/;

export function readBundlerLock(text: string, mirror?: string): Lock {
  const lock: Lock = { specs: [], direct: [], checksums: new Map(), hasDirect: false, abiChecksums: false };
  let section: string | undefined;
  let spec: GemSpec | undefined;
  let source: PackageSource | undefined;
  let inSpecs = false;
  let sawSpecs = false;
  let remotes: string[] = [];
  let publicRegistry = false;
  let mirrorRegistry = false;
  for (const { text: row, offset } of readLines(text)) {
    if (!row.trim()) continue;
    if (!row.startsWith(' ')) {
      if (!/^[A-Z][A-Z0-9 ]+$/.test(row.trimEnd()) || (source !== undefined && !inSpecs)) throw invalid(offset);
      section = row.trimEnd();
      source = sources.get(section);
      spec = undefined;
      inSpecs = false;
      remotes = [];
      publicRegistry = false;
      mirrorRegistry = false;
      lock.hasDirect ||= section === 'DEPENDENCIES';
      continue;
    }
    if (source !== undefined) {
      if (row.trimEnd() === '  specs:') {
        if (inSpecs) throw invalid(offset);
        inSpecs = true;
        sawSpecs = true;
        publicRegistry = source === 'registry' && remotes.length === 1 && registryHost(remotes[0], 'rubygems.org');
        mirrorRegistry = source === 'registry' && remotes.length === 1 && configuredMirror(remotes[0], mirror);
      } else if (inSpecs) {
        spec = readSpecRow(lock.specs, spec, row, source, offset, publicRegistry, mirrorRegistry);
      } else if (!/^ {2}[A-Za-z_-]+: .+$/.test(row)) {
        throw invalid(offset);
      } else if (row.startsWith('  remote: ')) {
        remotes.push(row.slice('  remote: '.length).trim());
      }
    } else {
      readSectionRow(lock, section, row, offset);
    }
  }
  if (!sawSpecs || (source !== undefined && !inSpecs)) throw new Error('Gemfile.lock has no complete specs section');
  return lock;
}

function readSpecRow(specs: GemSpec[], current: GemSpec | undefined, row: string, source: PackageSource, offset: number,
  publicRegistry: boolean, mirrorRegistry: boolean): GemSpec {
  if (/^ {6}\S/.test(row) && current !== undefined) {
    current.requirements.push(requirement(row.trim(), offset));
    current.endLine = offset + 1;
    return current;
  }
  if (!/^ {4}\S/.test(row)) throw invalid(offset);
  const match = coordinate.exec(row.trim());
  if (match === null || match[4] !== '') throw invalid(offset);
  const [, name, version, platform] = match;
  const spec = { name: name!, version: version!, platform, source, publicRegistry, mirrorRegistry, line: offset + 1, endLine: offset + 1,
    requirements: [] };
  specs.push(spec);
  return spec;
}

function readSectionRow(lock: Lock, section: string | undefined, row: string, offset: number): void {
  if (section === undefined) throw invalid(offset);
  if (section === 'DEPENDENCIES') {
    if (!/^ {2}\S/.test(row)) throw invalid(offset);
    lock.direct.push(requirement(row.trim(), offset));
  } else if (section === 'CHECKSUMS') {
    rememberChecksum(lock.checksums, row.trim(), offset);
  } else if (section === 'CONTENT ADDRESSES') {
    lock.abiChecksums = true;
  }
}

function requirement(row: string, offset: number): Requirement {
  const match = /^([A-Za-z0-9_.-]+)(?: \(([^()]*)\))?!?$/.exec(row);
  if (match === null) throw invalid(offset);
  const exactVersion = /^=\s*([0-9]+(?:\.[A-Za-z0-9]+)*)$/.exec(match[2] ?? '')?.[1];
  return { name: match[1]!, exactVersion };
}

function rememberChecksum(checksums: Map<string, string>, row: string, offset: number): void {
  const match = coordinate.exec(row);
  if (match === null) throw invalid(offset);
  const [, name, version, platform, suffix] = match;
  const digest = /(?:^|\s|,)sha256=([a-fA-F0-9]{64})(?=$|\s|,)/.exec(suffix!)?.[1];
  if (digest === undefined) {
    if (suffix!.includes('sha256=')) throw invalid(offset);
    return;
  }
  const key = gemKey({ name: name!, version: version!, platform });
  const previous = checksums.get(key);
  if (previous !== undefined && previous !== digest.toLowerCase()) throw invalid(offset);
  checksums.set(key, digest.toLowerCase());
}

export function gemKey({ name, version, platform }: Coordinate): string {
  return JSON.stringify([name, version, platform ?? 'ruby']);
}

function invalid(offset: number): Error {
  return new Error('Invalid Gemfile.lock record on line ' + (offset + 1));
}
