import { declaredKind, manifestAt, relativeFolder } from './yarn-manifest.js';
import { overrideTarget, uniqueMatch } from './yarn-semver.js';
import { readSyml } from './yarn-syml.js';
import { yarnRegistryFor } from './yarn-registry.js';
import type { SymlNode } from './yarn-syml.js';
import { splitDescriptor } from './yarn-graph.js';
import type { Qualifier } from './js-package.js';
import type { EdgeKind, Entry, Link, YarnDraft } from './yarn-graph.js';
import type { LockInput, PackageSource } from '../model.js';

interface Dependency {
  readonly name: string;
  readonly range: string;
  readonly optional: boolean;
}

interface BerryEntry extends Entry {
  readonly descriptors: readonly string[];
  readonly resolution: string;
  readonly reference: string;
  readonly dependencies: readonly Dependency[];
  readonly workspace?: string;
  /** The locator a patch or virtual package derives from. */
  readonly base?: string;
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** The `::key=value&...` parameters Yarn appends to some references. */
function parameters(reference: string): ReadonlyMap<string, string> {
  const start = reference.indexOf('::');
  const result = new Map<string, string>();
  if (start < 0) return result;
  for (const pair of reference.slice(start + 2).split('&')) {
    const equals = pair.indexOf('=');
    if (equals > 0) result.set(pair.slice(0, equals), decode(pair.slice(equals + 1)));
  }
  return result;
}

function withoutParameters(text: string): string {
  const start = text.indexOf('::');
  return start < 0 ? text : text.slice(0, start);
}

const gitReference = /^(?:git\+|git:|ssh:|github:|gitlab:|bitbucket:)|#commit=|\.git(?:#|$)/;

interface Origin {
  readonly source: PackageSource;
  readonly qualifiers: readonly Qualifier[];
  readonly base?: string;
}

/** Tell where a resolved Berry reference comes from and what keeps it apart from same-version packages. */
function origin(name: string, reference: string, depth = 0): Origin {
  if (depth > 4) throw new Error('Nested Yarn reference is too deep');
  const locator = parameters(reference).get('locator');
  const scoped = (pairs: Qualifier[]): Qualifier[] => locator === undefined ? pairs : [...pairs, ['locator', locator]];
  if (reference.startsWith('npm:')) return { source: 'registry', qualifiers: [] };
  if (reference.startsWith('workspace:')) return { source: 'path', qualifiers: [] };
  if (/^(?:link|portal|file):/.test(reference)) {
    return { source: 'path', qualifiers: scoped([['path', withoutParameters(reference.slice(reference.indexOf(':') + 1))]]) };
  }
  if (reference.startsWith('virtual:') || reference.startsWith('patch:')) {
    const hash = reference.indexOf('#');
    if (hash < 0) throw new Error('Invalid Yarn reference ' + reference);
    if (reference.startsWith('virtual:')) {
      const inner = origin(name, reference.slice(hash + 1), depth + 1);
      return { source: inner.source, base: name + '@' + reference.slice(hash + 1),
        qualifiers: [...inner.qualifiers, ['virtual', reference.slice(8, hash)]] };
    }
    const base = decode(reference.slice(6, hash));
    const parts = splitDescriptor(base);
    if (parts === undefined) throw new Error('Invalid Yarn patch ' + reference);
    const inner = origin(parts.name, parts.range, depth + 1);
    const patch = parameters(reference).get('hash') ?? withoutParameters(reference.slice(hash + 1));
    return { source: inner.source, base, qualifiers: scoped([...inner.qualifiers, ['patch', patch]]) };
  }
  if (gitReference.test(reference)) return { source: 'git', qualifiers: [['vcs_url', reference]] };
  if (/^https?:/.test(reference)) return { source: 'url', qualifiers: [['download_url', reference]] };
  return { source: 'unknown', qualifiers: scoped([['resolution', withoutParameters(reference)]]) };
}

function map(node: SymlNode | undefined, what: string): ReadonlyMap<string, SymlNode> {
  if (node === undefined) return new Map();
  if (typeof node.value === 'string') throw new Error('Invalid Yarn ' + what + ' on line ' + node.line);
  return node.value;
}

function text(node: SymlNode | undefined, what: string): string | undefined {
  if (node === undefined) return undefined;
  if (typeof node.value !== 'string') throw new Error('Invalid Yarn ' + what + ' on line ' + node.line);
  return node.value;
}

function readDependencies(fields: ReadonlyMap<string, SymlNode>): Dependency[] {
  const meta = map(fields.get('dependenciesMeta'), 'dependenciesMeta');
  const optionalNames = new Set<string>();
  for (const [key, node] of meta) {
    if (text(map(node, 'dependenciesMeta').get('optional'), 'dependenciesMeta') !== 'true') continue;
    optionalNames.add(splitDescriptor(key)?.name ?? key);
  }
  const dependencies: Dependency[] = [];
  for (const [field, optional] of [['dependencies', false], ['optionalDependencies', true]] as const) {
    for (const [name, node] of map(fields.get(field), field)) {
      dependencies.push({ name, range: text(node, field)!, optional: optional || optionalNames.has(name) });
    }
  }
  return dependencies;
}

function readEntry(key: string, node: SymlNode): BerryEntry {
  const fields = map(node, 'entry');
  const resolution = text(fields.get('resolution'), 'resolution');
  const locator = resolution === undefined ? undefined : splitDescriptor(resolution);
  if (locator === undefined || locator.range === '') throw new Error('Missing Yarn resolution on line ' + node.line);
  const descriptors = key.split(/ *, */);
  if (descriptors.some(descriptor => splitDescriptor(descriptor) === undefined)) throw new Error('Invalid Yarn entry key on line ' + node.line);
  const version = text(fields.get('version'), 'version');
  const checksum = /^(?:[^/]+\/)?([0-9a-f]{128})$/i.exec(text(fields.get('checksum'), 'checksum') ?? '');
  const { source, qualifiers, base } = origin(locator.name, locator.range);
  return { name: locator.name, ...(version === undefined ? {} : { version }), source, qualifiers,
    identity: resolution!, fallback: ['resolution', locator.range], line: node.line, endLine: node.endLine,
    ...(checksum === null ? {} : { integrity: 'sha512:' + checksum[1]!.toLowerCase() }),
    descriptors, resolution: resolution!, reference: locator.range, dependencies: readDependencies(fields),
    ...(locator.range.startsWith('workspace:') ? { workspace: locator.range.slice(10) } : {}),
    ...(base === undefined ? {} : { base }) };
}

interface Override {
  readonly name: string;
  readonly range?: string;
  readonly value: string;
}

function append<T>(index: Map<string, T[]>, key: string, value: T): void {
  const list = index.get(key) ?? [];
  list.push(value);
  index.set(key, list);
}

/** Entries reachable by a descriptor key, also indexed by the consumer their `locator` parameter names. */
class Candidates {
  private readonly all = new Map<string, Set<number>>();
  private readonly scoped = new Map<string, Set<number>>();

  add(key: string, index: number, locator: string | undefined): void {
    for (const [map, at] of [[this.all, key], [this.scoped, locator === undefined ? undefined : key + '\0' + locator]] as const) {
      if (at === undefined) continue;
      const set = map.get(at) ?? new Set<number>();
      set.add(index);
      map.set(at, set);
    }
  }

  /** The only candidate, or the only one scoped to the consumer, as Yarn scopes relative references. */
  choose(key: string, consumer: string): number | undefined {
    const all = this.all.get(key);
    if (all === undefined) return undefined;
    const pick = all.size === 1 ? all : this.scoped.get(key + '\0' + consumer);
    return pick?.size === 1 ? pick.values().next().value : undefined;
  }
}

/** Bounds the fallback work one name can cost; real lockfiles hold a handful of versions per name. */
const fallbackLimit = 256;

class Resolver {
  private readonly exact = new Map<string, number>();
  private readonly loose = new Candidates();
  private readonly patched = new Candidates();
  private readonly resolutions = new Map<string, number>();
  private readonly registry = new Map<string, { readonly index: number; readonly version?: string }[]>();
  private readonly patches = new Map<string, number[]>();
  private readonly overrides = new Map<string, Override[]>();
  private readonly matches = new Map<string, number | undefined>();

  constructor(private readonly entries: readonly BerryEntry[], overrides: readonly Override[]) {
    for (const override of overrides) {
      if ((this.overrides.get(override.name)?.length ?? 0) < fallbackLimit) append(this.overrides, override.name, override);
    }
    entries.forEach((entry, index) => {
      this.resolutions.set(entry.resolution, index);
      if (entry.reference.startsWith('npm:')) append(this.registry, entry.name, { index, version: entry.version });
      if (entry.base !== undefined && entry.reference.startsWith('patch:')) append(this.patches, entry.base, index);
      for (const descriptor of entry.descriptors) {
        if (this.exact.has(descriptor)) throw new Error('Duplicate Yarn descriptor ' + descriptor);
        this.exact.set(descriptor, index);
        const locator = parameters(descriptor).get('locator');
        const stripped = withoutParameters(descriptor);
        if (stripped !== descriptor) this.loose.add(stripped, index, locator);
        const { range } = splitDescriptor(descriptor)!;
        if (!range.startsWith('patch:')) continue;
        const hash = range.indexOf('#');
        if (hash < 0) throw new Error('Invalid Yarn patch descriptor ' + descriptor);
        this.patched.add(decode(range.slice(6, hash)), index, locator);
      }
    });
  }

  /**
   * Resolve a dependency of the consumer locator: the exact descriptor, then a root `resolutions` override,
   * then the only locked version that fits. A patch of the bound package wins over its base, as Yarn installs it.
   */
  resolve(name: string, range: string, consumer: string): number | undefined {
    const exact = this.exactly(name, range, consumer);
    if (exact !== undefined) return exact;
    const declared = range.replace(/^npm:/, '');
    const overridden = new Set<number>();
    for (const override of this.overrides.get(name) ?? []) {
      if (override.range !== undefined && override.range.replace(/^npm:/, '') !== declared) continue;
      const target = this.exactly(name, override.value, consumer);
      if (target !== undefined) overridden.add(target);
    }
    if (overridden.size === 1) return overridden.values().next().value;
    const key = name + '\0' + range;
    if (!this.matches.has(key)) {
      const candidates = this.registry.get(name) ?? [];
      this.matches.set(key, candidates.length > fallbackLimit ? undefined : uniqueMatch(range, candidates));
    }
    const unique = this.matches.get(key);
    if (unique === undefined) return undefined;
    const patched = this.patches.get(this.entries[unique]!.resolution);
    return patched?.length === 1 ? patched[0] : unique;
  }

  private exactly(name: string, range: string, consumer: string): number | undefined {
    const forms = [name + '@' + range];
    if (!/^[a-z][a-z0-9+.-]*:/i.test(range)) forms.push(name + '@npm:' + range);
    for (const form of forms) {
      const patch = this.patched.choose(form, consumer);
      if (patch !== undefined) return patch;
    }
    for (const form of forms) {
      const found = this.exact.get(form) ?? this.loose.choose(form, consumer);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  locate(resolution: string): number | undefined {
    return this.resolutions.get(resolution);
  }
}

function workspaceKind(declared: EdgeKind | undefined, optional: boolean): EdgeKind | undefined {
  if (declared === undefined) return undefined;
  return optional && declared === 'prod' ? 'optional' : declared;
}

export function readBerry(input: LockInput): YarnDraft {
  const document = readSyml(input.text);
  const metadata = map(document.get('__metadata'), '__metadata');
  const version = text(metadata.get('version'), '__metadata version') ?? '';
  if (!/^\d+$/.test(version) || Number(version) < 4 || Number(version) > 10) {
    throw new Error('Unsupported Yarn lockfile version ' + version);
  }
  const registryFor = input.detectPublicRegistry || input.registryMirrors?.npm !== undefined ? yarnRegistryFor(input) : undefined;
  const entries: BerryEntry[] = [];
  for (const [key, node] of document) {
    if (key === '__metadata') continue;
    const entry = readEntry(key, node);
    // An override such as an explicit tarball in the reference is not resolved through the configured registry.
    const origin = entry.version && entry.reference === 'npm:' + entry.version ? registryFor?.(entry.name) : undefined;
    entries.push(origin ? { ...entry, ...origin } : entry);
  }
  const overrides: Override[] = [];
  for (const [key, value] of manifestAt(input, '')?.resolutions ?? []) {
    const target = overrideTarget(key);
    if (target !== undefined) overrides.push({ ...target, value });
  }
  const resolver = new Resolver(entries, overrides);
  const links: Link[] = [];
  const roots: number[] = [];
  let unresolved = false;
  let manifests = 0;
  let unclassified = false;
  entries.forEach((entry, from) => {
    const folder = entry.workspace === undefined ? undefined : relativeFolder(entry.workspace);
    const manifest = folder === undefined ? undefined : manifestAt(input, folder);
    if (entry.workspace !== undefined) {
      roots.push(from);
      if (manifest === undefined) unclassified = true;
      else manifests++;
    }
    if (entry.base !== undefined) {
      const to = resolver.locate(entry.base);
      if (to === undefined) unresolved = true;
      else links.push({ from, to, kind: 'prod' });
    }
    for (const { name, range, optional } of entry.dependencies) {
      const to = resolver.resolve(name, range, entry.resolution);
      if (to === undefined) {
        unresolved ||= !optional;
        continue;
      }
      let kind: EdgeKind = optional ? 'optional' : 'prod';
      if (entry.workspace !== undefined && manifest !== undefined) {
        const declared = workspaceKind(declaredKind(manifest, name), optional);
        if (declared === undefined) unclassified = true;
        else kind = declared;
      }
      links.push({ from, to, kind });
    }
  });
  return { entries, links, roots, rootsKnown: roots.length > 0, unresolved,
    groupsKnown: manifests === 0 ? 'none' : unclassified ? 'partial' : 'full' };
}
