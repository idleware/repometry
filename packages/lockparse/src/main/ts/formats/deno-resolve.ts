import { splitNameAt } from './js-package.js';
import type { DenoJsr, DenoLock, DenoNpm, NpmReference } from './deno-lock.js';

/** Look packages up by native id and by name, where a name stands for a package only when it is the only one. */
class Index<T extends { readonly id: string; readonly name: string }> {
  private readonly ids = new Map<string, T>();
  private readonly names = new Map<string, T | null>();

  constructor(items: readonly T[]) {
    for (const item of items) {
      this.ids.set(item.id, item);
      this.names.set(item.name, this.names.has(item.name) ? null : item);
    }
  }

  byId(id: string): T | undefined {
    return this.ids.get(id);
  }

  byName(name: string): T | undefined {
    return this.names.get(name) ?? undefined;
  }
}

export class Resolver {
  readonly npm: Index<DenoNpm>;
  readonly jsr: Index<DenoJsr>;
  /** The only requested specifier per `scheme:name`, which a dependency without a range stands for. */
  private readonly requested = new Map<string, string | null>();

  constructor(private readonly lock: DenoLock) {
    this.npm = new Index(lock.npm);
    this.jsr = new Index(lock.jsr);
    for (const specifier of lock.specifiers.keys()) {
      const { name, rest } = splitNameAt(specifier.slice(4));
      const key = specifier.slice(0, 4) + name;
      if (rest !== undefined) this.requested.set(key, this.requested.has(key) ? null : specifier);
    }
  }

  /** Resolve a requested specifier such as `npm:chalk@^5`, `jsr:@std/path@1` or, in v2, `chalk@5`. */
  specifier(specifier: string): DenoNpm | DenoJsr | undefined {
    const { lock } = this;
    const resolved = lock.specifiers.get(specifier);
    if (lock.layout === 2) return resolved === undefined ? undefined : this.npm.byId(resolved.replace(/^npm:/, ''));
    const scheme = specifier.slice(0, 4);
    if (scheme !== 'npm:' && scheme !== 'jsr:') return undefined;
    const index: Index<DenoNpm | DenoJsr> = scheme === 'npm:' ? this.npm : this.jsr;
    const { name, rest } = splitNameAt(specifier.slice(4));
    if (resolved !== undefined) {
      // v3 records a locator (`npm:name@version`); v4 and v5 record the version alone.
      const locator = resolved.startsWith(scheme) ? resolved.slice(4) : undefined;
      return locator !== undefined ? index.byId(locator) : index.byId(name + '@' + resolved) ?? index.byId(resolved);
    }
    if (rest !== undefined) return index.byId(name + '@' + rest);
    const only = this.requestOf(specifier);
    return only !== specifier ? this.specifier(only) : index.byName(name);
  }

  /** The specifiers key a dependency goes through: JSR package dependencies in v4 and v5 drop the range when one specifier requests that name. */
  requestOf(specifier: string): string {
    if (this.lock.specifiers.has(specifier)) return specifier;
    const { name, rest } = splitNameAt(specifier.slice(4));
    return rest === undefined ? this.requested.get(specifier.slice(0, 4) + name) ?? specifier : specifier;
  }

  reference({ name, id }: NpmReference): DenoNpm | undefined {
    return id === undefined ? this.npm.byName(name) : this.npm.byId(id);
  }
}

export function directRequests(lock: DenoLock, resolver: Resolver): { requests: readonly string[]; exact: boolean } {
  if (lock.workspace !== undefined) return { requests: lock.workspace, exact: true };
  // Without a workspace record the specifiers are what the code imports, plus requirements of JSR packages.
  const transitive = new Set(lock.jsr.flatMap(pkg => pkg.dependencies.map(dependency => resolver.requestOf(dependency))));
  const requests = [...lock.specifiers.keys()].filter(specifier => !transitive.has(specifier));
  return { requests, exact: requests.length === lock.specifiers.size };
}
