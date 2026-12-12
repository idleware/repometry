import { locateJsonSpans, pointer } from '../json-spans.js';
import { isRecord, readJson } from '../json.js';
import { isPackageName, splitNameAt } from './js-package.js';

/** A reference to an npm package: the exact native id, or a bare name that stands for the only package of that name. */
export interface NpmReference {
  readonly name: string;
  readonly id?: string;
}

export interface DenoNpm {
  /** Native id: `name@version` with an optional `_peer@version` suffix. */
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly peers?: string;
  readonly dependencies: readonly NpmReference[];
  readonly optionalDependencies: readonly NpmReference[];
  readonly integrity?: string;
  readonly tarball?: string;
  readonly line: number;
  readonly endLine: number;
}

export interface DenoJsr {
  /** Native key: `@scope/name@version`. */
  readonly id: string;
  readonly name: string;
  readonly version: string;
  /** Specifiers such as `jsr:@std/internal@^1.0.12` or `npm:chalk@5`. */
  readonly dependencies: readonly string[];
  readonly integrity?: string;
  readonly line: number;
  readonly endLine: number;
}

export interface DenoLock {
  /** The generation whose section layout the file uses: 2, 3, or 4 for v4 and v5. */
  readonly layout: 2 | 3 | 4;
  readonly specifiers: ReadonlyMap<string, string>;
  readonly npm: readonly DenoNpm[];
  readonly jsr: readonly DenoJsr[];
  /** Specifiers the project and its members request, when the lockfile records a `workspace`. */
  readonly workspace?: readonly string[];
}

type Path = readonly string[];

function entries(value: unknown, section: string): [string, unknown][] {
  if (value === undefined) return [];
  if (!isRecord(value)) throw new Error(`Deno lockfile ${section} must be an object`);
  return Object.entries(value);
}

function strings(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) throw new Error(`Deno lockfile ${field} must be a list of strings`);
  return value;
}

/** `name`, `name@version_peers`, or the alias form `alias@npm:name@version`. */
function npmReference(text: string): NpmReference {
  const alias = splitNameAt(text);
  const target = alias.rest?.startsWith('npm:') ? splitNameAt(alias.rest.slice(4)) : alias;
  if (!isPackageName(target.name)) throw new Error(`Invalid Deno npm reference ${JSON.stringify(text)}`);
  return target.rest ? { name: target.name, id: target.name + '@' + target.rest } : { name: target.name };
}

function npmReferences(value: unknown, field: string): NpmReference[] {
  if (isRecord(value)) {
    // Up to v3 a dependency maps its name to the native id it resolves to.
    return Object.values(value).map(id => {
      if (typeof id !== 'string') throw new Error(`Deno lockfile ${field} must map names to ids`);
      return npmReference(id);
    });
  }
  return strings(value, field).map(npmReference);
}

function nameAndVersion(id: string, section: string): { name: string; version: string } {
  const { name, rest } = splitNameAt(id);
  if (!isPackageName(name) || !rest) throw new Error(`Invalid Deno ${section} package ${JSON.stringify(id)}`);
  return { name, version: rest };
}

function npmIntegrity(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  // Mirrors that serve only `dist.shasum` leave bare SHA-1 hex, which npm itself writes as a sha1 SRI.
  return /^[a-f\d]{40}$/.test(value) ? 'sha1-' + Buffer.from(value, 'hex').toString('base64') : value || undefined;
}

type Span = { line: number; endLine: number };
type Spans = ReadonlyMap<string, Span>;

/** A package entry with its position in the file. */
function located(path: Path, id: string, entry: unknown, spans: Spans, section: string): [Record<string, unknown>, Span] {
  const span = spans.get(pointer([...path, id]));
  if (!isRecord(entry) || span === undefined) throw new Error(`Invalid Deno ${section} package ${JSON.stringify(id)}`);
  return [entry, span];
}

function readNpm(path: Path, raw: [string, unknown][], spans: Spans): DenoNpm[] {
  return raw.map(([id, value]): DenoNpm => {
    const [entry, span] = located(path, id, value, spans, 'npm');
    const { name, version: full } = nameAndVersion(id, 'npm');
    const split = full.indexOf('_');
    const version = split < 0 ? full : full.slice(0, split);
    if (!version) throw new Error(`Invalid Deno npm package ${JSON.stringify(id)}`);
    const integrity = npmIntegrity(entry.integrity);
    const tarball = typeof entry.tarball === 'string' ? entry.tarball : undefined;
    return { id, name, version, ...split < 0 ? {} : { peers: full.slice(split + 1) }, ...span,
      dependencies: npmReferences(entry.dependencies, 'npm dependencies'),
      optionalDependencies: npmReferences(entry.optionalDependencies, 'npm optionalDependencies'),
      ...integrity === undefined ? {} : { integrity }, ...tarball === undefined ? {} : { tarball } };
  });
}

function readJsr(path: Path, raw: [string, unknown][], spans: Spans): DenoJsr[] {
  return raw.map(([id, value]): DenoJsr => {
    const [entry, span] = located(path, id, value, spans, 'jsr');
    const sha256 = typeof entry.integrity === 'string' && /^[a-f\d]{64}$/.test(entry.integrity);
    return { id, ...nameAndVersion(id, 'jsr'), ...span, dependencies: strings(entry.dependencies, 'jsr dependencies'),
      ...sha256 ? { integrity: 'sha256:' + entry.integrity } : {} };
  });
}

function workspaceSpecifiers(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error('Deno lockfile workspace must be an object');
  return [...ownSpecifiers(value), ...entries(value.members, 'workspace members').flatMap(([, member]) => ownSpecifiers(member))];
}

function ownSpecifiers(block: unknown): string[] {
  if (!isRecord(block)) return [];
  const dependencies = strings(block.dependencies, 'workspace dependencies');
  return isRecord(block.packageJson)
    ? [...dependencies, ...strings(block.packageJson.dependencies, 'workspace packageJson dependencies')] : dependencies;
}

function populated(...sections: unknown[]): boolean {
  return sections.some(section => isRecord(section) && Object.keys(section).length > 0);
}

/**
 * Deno upgrades a lockfile from its declared version, so a section layout at or above that version is read and one
 * below it is ignored. The lowest populated layout wins, as in Deno.
 */
function layoutOf(lock: Record<string, unknown>, declared: number): 2 | 3 | 4 {
  const npm: Record<string, unknown> = isRecord(lock.npm) ? lock.npm : {};
  const nested: Record<string, unknown> = isRecord(lock.packages) ? lock.packages : {};
  const legacy = declared <= 2 && (isRecord(npm.packages) || isRecord(npm.specifiers));
  if (legacy && populated(npm.packages, npm.specifiers)) return 2;
  if (declared <= 3 && populated(nested.specifiers, nested.npm, nested.jsr)) return 3;
  return legacy ? 2 : 4;
}

/** Where the package sections of a layout live. */
function sectionsOf(lock: Record<string, unknown>, layout: 2 | 3 | 4): { root: Path; container: unknown; npm: string } {
  if (layout === 2) return { root: ['npm'], container: lock.npm, npm: 'packages' };
  if (layout === 3) return { root: ['packages'], container: lock.packages, npm: 'npm' };
  return { root: [], container: lock, npm: 'npm' };
}

function specifiersOf(value: unknown): Map<string, string> {
  const specifiers = new Map<string, string>();
  for (const [key, target] of entries(value, 'specifiers')) {
    if (typeof target !== 'string') throw new Error('Deno lockfile specifiers must map to strings');
    specifiers.set(key, target);
  }
  return specifiers;
}

export function readDenoLock(text: string): DenoLock {
  const lock = readJson(text);
  if (!isRecord(lock)) throw new Error('Deno lockfile must declare an object');
  if (typeof lock.version !== 'string' || !/^[2-5]$/.test(lock.version)) throw new Error('Unsupported Deno lockfile version');
  const layout = layoutOf(lock, Number(lock.version));
  const sections = sectionsOf(lock, layout);
  const { root, container } = sections;
  if (!isRecord(container)) throw new Error('Deno lockfile sections must be objects');
  const npmPath = [...root, sections.npm];
  const npm = entries(container[sections.npm], 'npm');
  const jsr = layout === 2 ? [] : entries(container.jsr, 'jsr');
  const specifiers = specifiersOf(container.specifiers);
  const wanted = new Set([...npm.map(([id]) => pointer([...npmPath, id])), ...jsr.map(([id]) => pointer([...root, 'jsr', id]))]);
  const spans = locateJsonSpans(text, wanted, 3);
  const workspace = workspaceSpecifiers(lock.workspace);
  return { layout, specifiers, npm: readNpm(npmPath, npm, spans), jsr: readJsr([...root, 'jsr'], jsr, spans),
    ...workspace === undefined ? {} : { workspace } };
}
