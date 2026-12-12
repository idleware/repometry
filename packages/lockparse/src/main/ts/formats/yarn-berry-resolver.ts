import { decode, parameters, withoutParameters } from './yarn-berry-origin.js';
import { uniqueMatch } from './yarn-semver.js';
import { splitDescriptor } from './yarn-graph.js';
import type { BerryEntry } from './yarn-berry-entry.js';

export interface Override {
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

export class Resolver {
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
      for (const descriptor of entry.descriptors) this.index(descriptor, index);
    });
  }

  private index(descriptor: string, index: number): void {
    if (this.exact.has(descriptor)) throw new Error('Duplicate Yarn descriptor ' + descriptor);
    this.exact.set(descriptor, index);
    const locator = parameters(descriptor).get('locator');
    const stripped = withoutParameters(descriptor);
    if (stripped !== descriptor) this.loose.add(stripped, index, locator);
    const { range } = splitDescriptor(descriptor)!;
    if (!range.startsWith('patch:')) return;
    const hash = range.indexOf('#');
    if (hash < 0) throw new Error('Invalid Yarn patch descriptor ' + descriptor);
    this.patched.add(decode(range.slice(6, hash)), index, locator);
  }

  /**
   * Resolve a dependency of the consumer locator: the exact descriptor, then a root `resolutions` override,
   * then the only locked version that fits. A patch of the bound package wins over its base, as Yarn installs it.
   */
  resolve(name: string, range: string, consumer: string): number | undefined {
    const bound = this.exactly(name, range, consumer) ?? this.overridden(name, range, consumer);
    if (bound !== undefined) return bound;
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

  private overridden(name: string, range: string, consumer: string): number | undefined {
    const declared = range.replace(/^npm:/, '');
    const overridden = new Set<number>();
    for (const override of this.overrides.get(name) ?? []) {
      if (override.range !== undefined && override.range.replace(/^npm:/, '') !== declared) continue;
      const target = this.exactly(name, override.value, consumer);
      if (target !== undefined) overridden.add(target);
    }
    return overridden.size === 1 ? overridden.values().next().value : undefined;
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
