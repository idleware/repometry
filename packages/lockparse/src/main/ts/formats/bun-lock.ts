import { locateJsonSpans, pointer } from '../json-spans.js';
import { isRecord, readJson } from '../json.js';
import { isPackageName, splitNameAt } from './js-package.js';
import { jsoncToJson } from './jsonc.js';
import type { PackageSource } from '../model.js';

/** Dependency declarations of a workspace or a package, by kind. */
export interface BunDeclarations {
  readonly dependencies: readonly string[];
  readonly devDependencies: readonly string[];
  readonly optionalDependencies: readonly string[];
  readonly peerDependencies: readonly string[];
  readonly optionalPeers: ReadonlySet<string>;
}

export interface BunWorkspace extends BunDeclarations {
  readonly path: string;
  readonly name?: string;
  readonly version?: string;
  readonly line: number;
  readonly endLine: number;
}

type BunKind = PackageSource | 'workspace' | 'root';

export interface BunEntry extends BunDeclarations {
  readonly key: string;
  /** The `packages` key split into install-path segments, a scoped name being one segment. */
  readonly segments: readonly string[];
  readonly name: string;
  /** What follows `name@` in the tuple's first slot: a version, `workspace:<path>`, a git, file or URL reference. */
  readonly resolution: string;
  readonly kind: BunKind;
  readonly registry?: string;
  readonly integrity?: string;
  readonly line: number;
  readonly endLine: number;
}

interface BunLock {
  readonly workspaces: readonly BunWorkspace[];
  readonly entries: readonly BunEntry[];
}

const segmentLimit = 32;
const sri = /^sha(?:1|256|384|512)-[A-Za-z0-9+/]+={0,2}(?:\s+sha(?:1|256|384|512)-[A-Za-z0-9+/]+={0,2})*$/;

function names(value: unknown): string[] {
  return isRecord(value) ? Object.keys(value).filter(isPackageName) : [];
}

function declarations(value: unknown): BunDeclarations {
  const info = isRecord(value) ? value : {};
  const peers = Array.isArray(info.optionalPeers) ? info.optionalPeers.filter(item => typeof item === 'string') : [];
  return { dependencies: names(info.dependencies), devDependencies: names(info.devDependencies),
    optionalDependencies: names(info.optionalDependencies), peerDependencies: names(info.peerDependencies),
    optionalPeers: new Set(peers) };
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value) throw new Error(`Bun workspace ${field} must be a non-empty string`);
  return value;
}

/** Split a `packages` key into install-path segments: `@scope/parent/child` is `@scope/parent` then `child`. */
function segmentsOf(key: string): string[] {
  const parts = key.split('/');
  const segments: string[] = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    segments.push(part.startsWith('@') && index + 1 < parts.length ? part + '/' + parts[++index] : part);
  }
  if (segments.length > segmentLimit || !segments.every(isPackageName)) throw new Error(`Invalid bun package key ${JSON.stringify(key.slice(0, 200))}`);
  return segments;
}

/** Resolution patterns in the order they decide the kind: a URL to a tarball is a URL, not a path. */
const kinds: readonly (readonly [RegExp, BunKind])[] = [[/^(?:file|link|portal):/, 'path'],
  [/^(?:git\+|git:|github:|gitlab:|bitbucket:)/, 'git'], [/^https?:\/\//, 'url'], [/^(?:\.{0,2}\/|~\/)|\.t(?:ar\.)?gz$/, 'path']];

function kindOf(resolution: string, registry: boolean): BunKind {
  if (resolution.startsWith('workspace:')) return 'workspace';
  if (resolution === 'root:') return 'root';
  return kinds.find(([pattern]) => pattern.test(resolution))?.[1] ?? (registry ? 'registry' : 'unknown');
}

function readEntry(key: string, raw: unknown, span: { line: number; endLine: number } | undefined): BunEntry {
  if (!Array.isArray(raw) || typeof raw[0] !== 'string' || span === undefined) throw new Error(`Invalid bun package ${JSON.stringify(key)}`);
  const { name, rest: resolution } = splitNameAt(raw[0]);
  if (!isPackageName(name) || !resolution) throw new Error(`Invalid bun package ${JSON.stringify(key)}`);
  const tail = raw.slice(1);
  // Registry tuples are `[id, registry, info, integrity]`; early hand-written locks drop the registry slot.
  const registry = typeof tail[0] === 'string' && !sri.test(tail[0]) && /^\d/.test(resolution) ? tail[0] : undefined;
  const kind = kindOf(resolution, registry !== undefined || /^\d+\.\d+\.\d+/.test(resolution));
  const integrity = tail.find((item): item is string => typeof item === 'string' && sri.test(item));
  return { key, segments: segmentsOf(key), name, resolution, kind, ...span, ...declarations(tail.find(isRecord)),
    ...(registry ? { registry } : {}), ...(integrity === undefined ? {} : { integrity }) };
}

function readWorkspace(path: string, raw: unknown, span: { line: number; endLine: number } | undefined): BunWorkspace {
  if (!isRecord(raw) || span === undefined) throw new Error(`Invalid bun workspace ${JSON.stringify(path)}`);
  const name = optionalString(raw.name, 'name');
  const version = optionalString(raw.version, 'version');
  return { path, ...span, ...declarations(raw), ...(name === undefined ? {} : { name }), ...(version === undefined ? {} : { version }) };
}

export function readBunLock(text: string): BunLock {
  const json = jsoncToJson(text);
  const lock = readJson(json);
  if (!isRecord(lock)) throw new Error('Bun lockfile must declare an object');
  if (lock.lockfileVersion !== 0 && lock.lockfileVersion !== 1 && lock.lockfileVersion !== 2) {
    throw new Error('Unsupported bun lockfileVersion');
  }
  if (!isRecord(lock.workspaces) || !isRecord(lock.packages)) throw new Error('Bun lockfile must contain workspaces and packages objects');
  const workspaces = Object.entries(lock.workspaces);
  const packages = Object.entries(lock.packages);
  const wanted = new Set([...workspaces.map(([path]) => pointer(['workspaces', path])), ...packages.map(([key]) => pointer(['packages', key]))]);
  const spans = locateJsonSpans(json, wanted, 2);
  return {
    workspaces: workspaces.map(([path, raw]) => readWorkspace(path, raw, spans.get(pointer(['workspaces', path])))),
    entries: packages.map(([key, raw]) => readEntry(key, raw, spans.get(pointer(['packages', key])))),
  };
}
