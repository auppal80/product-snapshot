/** In-memory cache with expiry and a size limit. Simultaneous loads of one key share a single call. */
export class TtlCache<T> {
  readonly #entries = new Map<string, { value: T; expiresAt: number }>();
  readonly #loading = new Map<string, Promise<T>>();

  constructor(
    private readonly options: { ttlMs: number; maxEntries: number; now?: () => number },
  ) {}

  /** A load that rejects is not stored. */
  async getOrLoad(key: string, load: () => Promise<T>): Promise<{ value: T; cached: boolean }> {
    const entry = this.#entries.get(key);
    if (entry && entry.expiresAt > this.#now()) return { value: entry.value, cached: true };
    this.#entries.delete(key);

    let loading = this.#loading.get(key);
    if (!loading) {
      loading = load()
        .then((value) => {
          this.#store(key, value);
          return value;
        })
        .finally(() => this.#loading.delete(key));
      this.#loading.set(key, loading);
    }
    return { value: await loading, cached: false };
  }

  #store(key: string, value: T): void {
    if (this.options.ttlMs <= 0) return;
    // A Map keeps insertion order, so its first key is the oldest entry.
    while (this.#entries.size >= this.options.maxEntries) {
      const oldest = this.#entries.keys().next();
      if (oldest.done) return;
      this.#entries.delete(oldest.value);
    }
    this.#entries.set(key, { value, expiresAt: this.#now() + this.options.ttlMs });
  }

  #now(): number {
    return (this.options.now ?? Date.now)();
  }
}
