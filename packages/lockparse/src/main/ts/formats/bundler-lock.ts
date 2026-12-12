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

interface Reader {
  readonly mirror?: string;
  section?: string;
  source?: PackageSource;
  spec?: GemSpec;
  inSpecs: boolean;
  sawSpecs: boolean;
  remotes: string[];
  publicRegistry: boolean;
  mirrorRegistry: boolean;
}

export function readBundlerLock(text: string, mirror?: string): Lock {
  const lock: Lock = { specs: [], direct: [], checksums: new Map(), hasDirect: false, abiChecksums: false };
  const reader: Reader = { mirror, inSpecs: false, sawSpecs: false, remotes: [], publicRegistry: false, mirrorRegistry: false };
  for (const { text: row, offset } of readLines(text)) {
    if (!row.trim()) continue;
    if (!row.startsWith(' ')) openSection(lock, reader, row, offset);
    else if (reader.source !== undefined) readSourceRow(lock, reader, reader.source, row, offset);
    else readSectionRow(lock, reader.section, row, offset);
  }
  if (!reader.sawSpecs || (reader.source !== undefined && !reader.inSpecs)) throw new Error('Gemfile.lock has no complete specs section');
  return lock;
}

function openSection(lock: Lock, reader: Reader, row: string, offset: number): void {
  if (!/^[A-Z][A-Z0-9 ]+$/.test(row.trimEnd()) || (reader.source !== undefined && !reader.inSpecs)) throw invalid(offset);
  const section = reader.section = row.trimEnd();
  reader.source = sources.get(section);
  reader.spec = undefined;
  reader.inSpecs = reader.publicRegistry = reader.mirrorRegistry = false;
  reader.remotes = [];
  lock.hasDirect ||= section === 'DEPENDENCIES';
}

function readSourceRow(lock: Lock, reader: Reader, source: PackageSource, row: string, offset: number): void {
  if (row.trimEnd() === '  specs:') {
    if (reader.inSpecs) throw invalid(offset);
    reader.inSpecs = reader.sawSpecs = true;
    const single = source === 'registry' && reader.remotes.length === 1;
    reader.publicRegistry = single && registryHost(reader.remotes[0], 'rubygems.org');
    reader.mirrorRegistry = single && configuredMirror(reader.remotes[0], reader.mirror);
  } else if (reader.inSpecs) {
    reader.spec = readSpecRow(lock.specs, reader, source, row, offset);
  } else if (!/^ {2}[A-Za-z_-]+: .+$/.test(row)) {
    throw invalid(offset);
  } else if (row.startsWith('  remote: ')) {
    reader.remotes.push(row.slice('  remote: '.length).trim());
  }
}

function readSpecRow(specs: GemSpec[], reader: Reader, source: PackageSource, row: string, offset: number): GemSpec {
  const current = reader.spec;
  if (/^ {6}\S/.test(row) && current !== undefined) {
    current.requirements.push(requirement(row.trim(), offset));
    current.endLine = offset + 1;
    return current;
  }
  if (!/^ {4}\S/.test(row)) throw invalid(offset);
  const match = coordinate.exec(row.trim());
  if (match === null || match[4] !== '') throw invalid(offset);
  const [, name, version, platform] = match;
  const { publicRegistry, mirrorRegistry } = reader;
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
