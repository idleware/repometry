import { isRecord, readJson } from '../json.js';
import { locateJsonSpans, pointer } from '../json-spans.js';
import type { LockFormat, LockGraph, LockInput, LockPackage, PackageSource } from '../model.js';

export const swift: LockFormat = { id: 'swift', ecosystem: 'swift', files: ['Package.resolved'],
  edges: false, direct: false, licenses: false };

function kind(value: unknown, location: string, legacy: boolean): PackageSource {
  if (legacy) return /^(?:\/|\.{1,2}\/|file:)/i.test(location) ? 'path' : 'git';
  switch (value) {
    case 'localSourceControl': return 'path';
    case 'remoteSourceControl': return 'git';
    case 'registry': return 'registry';
    default: return 'unknown';
  }
}

function remotePath(location: string): readonly string[] | undefined {
  try {
    const url = new URL(location);
    if (url.hostname) return [url.host, ...url.pathname.split('/').filter(Boolean).map(decodeURIComponent)];
  } catch {
    const scp = /^(?:[^@/:]+@)?([^/:]+):([^?#]+)$/.exec(location);
    if (scp) return [scp[1]!, ...scp[2]!.split('/').filter(Boolean)];
  }
  return undefined;
}

function swiftId(name: string, location: string, source: PackageSource, pin: string): string {
  const normalized = name.toLowerCase();
  let components: readonly string[] = [normalized];
  if (source === 'registry') {
    const separator = normalized.indexOf('.');
    if (separator > 0) components = [normalized.slice(0, separator), normalized.slice(separator + 1)];
  }
  if (source === 'git') {
    const path = remotePath(location);
    if (path && path.length >= 2) components = [...path.slice(0, -1), path.at(-1)!.replace(/\.git$/i, '').toLowerCase()];
  }
  return 'pkg:swift/' + components.map(encodeURIComponent).join('/') + '@' + encodeURIComponent(pin);
}

function readPin(value: unknown, legacy: boolean, recordLocalPackageEvidence: boolean): Omit<LockPackage, 'line' | 'endLine'> {
  if (!isRecord(value) || !isRecord(value.state)) throw new Error('Invalid Swift package pin');
  const name = legacy ? value.package : value.identity;
  const location = legacy ? value.repositoryURL : value.location;
  if (typeof name !== 'string' || !name.trim() || typeof location !== 'string') throw new Error('Incomplete Swift package pin');
  const version = typeof value.state.version === 'string' && value.state.version !== '' ? value.state.version : undefined;
  const revision = typeof value.state.revision === 'string' && value.state.revision !== '' ? value.state.revision : undefined;
  if (version === undefined && revision === undefined) throw new Error('Missing Swift package resolution');
  if (!legacy && typeof value.kind !== 'string') throw new Error('Missing Swift source kind');
  const source = kind(value.kind, location, legacy);
  const id = swiftId(name, location, source, version ?? revision!);
  return { id, name, ...(version === undefined ? {} : { version }), source,
    ...(recordLocalPackageEvidence && source === 'git' && revision !== undefined && /^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(revision)
      ? { sourceRevision: revision } : {}),
    groups: [], direct: 'unknown' };
}

export function readSwift({ text, recordLocalPackageEvidence = false }: LockInput): LockGraph {
  const value = readJson(text);
  if (!isRecord(value) || (value.version !== 1 && value.version !== 2 && value.version !== 3)) throw new Error('Unsupported Swift package lock');
  const legacy = value.version === 1;
  const path = legacy ? ['object', 'pins'] : ['pins'];
  const pins = legacy ? (isRecord(value.object) ? value.object.pins : undefined) : value.pins;
  if (!Array.isArray(pins)) throw new Error('Invalid Swift pin list');
  const keys = pins.map((_pin, index) => pointer([...path, index]));
  const spans = locateJsonSpans(text, new Set(keys), path.length + 1);
  const identities = new Set<string>();
  const packages = pins.map((pin, index): LockPackage => {
    const raw = readPin(pin, legacy, recordLocalPackageEvidence);
    const key = raw.name.toLowerCase();
    if (identities.has(key)) throw new Error('Duplicate Swift package identity');
    identities.add(key);
    const span = spans.get(keys[index]!);
    if (span === undefined) throw new Error('Missing Swift package provenance');
    return { ...raw, ...span };
  });
  return { format: 'swift', ecosystem: 'swift', packages, edges: [], roots: [],
    losses: ['edges', 'roots', 'direct', 'groups', 'licenses'] };
}
