const pathLimit = 1 << 18;

/**
 * Remembers a pure answer per path. A range reuses one registry and its steps for every commit, which ask about the same
 * paths again; the bound keeps a long range's memory flat, since an answer is recomputed after a clear, never changed.
 */
export function pathMemo<T>(compute: (path: string) => T): (path: string) => T {
  const known = new Map<string, T>();
  return path => {
    if (known.has(path)) return known.get(path)!;
    const value = compute(path);
    if (known.size >= pathLimit) known.clear();
    known.set(path, value);
    return value;
  };
}
