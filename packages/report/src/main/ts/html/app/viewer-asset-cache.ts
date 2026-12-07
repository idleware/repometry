interface Asset<T> {
  readonly value: T;
  readonly weight: number;
}

/** Amount of cache budget charged for a string, without encoding or copying it. */
export function textAsset(value: string | null): Asset<string> | null {
  return value === null ? null : { value, weight: value.length * 2 };
}

/** Share requests in flight and retain only a bounded set of recent results. */
export class ViewerAssetCache<T> {
  private readonly pending = new Map<string, Promise<T | null>>();
  private readonly ready = new Map<string, Asset<T | null>>();
  private weight = 0;

  constructor(private readonly maxEntries: number, private readonly maxWeight: number, private readonly keepMissing = false) {}

  get(key: string): T | null | undefined {
    const entry = this.ready.get(key);
    if (entry === undefined) return undefined;
    this.ready.delete(key);
    this.ready.set(key, entry);
    return entry.value;
  }

  load(key: string, read: () => Promise<Asset<T> | null>): Promise<T | null> {
    const ready = this.get(key);
    if (ready !== undefined) return Promise.resolve(ready);
    const pending = this.pending.get(key);
    if (pending !== undefined) return pending;

    const request = read().then(asset => {
      if (asset !== null || this.keepMissing) this.retain(key, asset);
      return asset?.value ?? null;
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, request);
    return request;
  }

  private retain(key: string, asset: Asset<T> | null): void {
    const weight = (asset?.weight ?? 0) + key.length * 2 + 64;
    if (weight > this.maxWeight) return;

    this.ready.set(key, { value: asset?.value ?? null, weight });
    this.weight += weight;
    for (const [oldest, entry] of this.ready) {
      if (this.ready.size <= this.maxEntries && this.weight <= this.maxWeight) break;
      this.ready.delete(oldest);
      this.weight -= entry.weight;
    }
  }
}
