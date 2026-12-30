import { parseHttpUrl, readPage, toSnapshot, type PageReading } from "../enrich.js";
import { Limiter } from "../limiter.js";
import { optionKey } from "../normalize.js";
import type { BrowserLoader } from "../browser-loader.js";
import { TtlCache } from "../ttl-cache.js";
import type { PageLoader, ProductSnapshot, Reason, Selected } from "../types.js";

export interface SnapshotRequest {
  url: string;
  selected?: Selected;
  render?: boolean;
  interact?: boolean;
}

export interface SnapshotResponse {
  data: ProductSnapshot;
  meta: { cached: boolean; fetchedAt: string };
}

export interface ServiceOptions {
  fetchPage: PageLoader;
  renderPage: PageLoader;
  selectOnPage: BrowserLoader["select"];
  cacheTtlMs: number;
  cacheMaxEntries: number;
  maxConcurrentLoads: number;
  maxQueuedLoads: number;
}

/** The page could not be loaded, so there is nothing to report about the product. */
export class PageLoadError extends Error {
  constructor(readonly reason: Reason) {
    super(reason.message);
    this.name = "PageLoadError";
  }
}

export class SnapshotService {
  readonly #cache: TtlCache<{ reading: PageReading; fetchedAt: string }>;
  readonly #liveCache: TtlCache<{ snapshot: ProductSnapshot; fetchedAt: string }>;
  readonly #limiter: Limiter;

  constructor(private readonly options: ServiceOptions) {
    this.#cache = new TtlCache({ ttlMs: options.cacheTtlMs, maxEntries: options.cacheMaxEntries });
    this.#liveCache = new TtlCache({ ttlMs: options.cacheTtlMs, maxEntries: options.cacheMaxEntries });
    this.#limiter = new Limiter(options.maxConcurrentLoads, options.maxQueuedLoads);
  }

  async snapshot({ url, selected = {}, render = false, interact = false }: SnapshotRequest): Promise<SnapshotResponse> {
    const requested = parseHttpUrl(url);
    if (interact) return this.#liveSnapshot(requested, selected);
    // The reading is cached, not the answer, so every selection on a page shares one load.
    // Load failures throw and are therefore never cached.
    const { value, cached } = await this.#cache.getOrLoad(`${render ? "render" : "fetch"} ${requested}`, () =>
      this.#limiter.run(async () => {
        const page = await (render ? this.options.renderPage : this.options.fetchPage)(requested);
        if (!page.ok) throw new PageLoadError(page.reason);
        return { reading: readPage(page.html, page.url), fetchedAt: new Date().toISOString() };
      }),
    );
    return {
      data: toSnapshot(value.reading, selected, requested),
      meta: { cached, fetchedAt: value.fetchedAt },
    };
  }

  /** What the page shows depends on the options chosen, so here each selection is cached separately. */
  async #liveSnapshot(url: string, selected: Selected): Promise<SnapshotResponse> {
    const options = Object.entries(selected).map(([name, value]) => [optionKey(name), String(value).trim()]);
    const key = JSON.stringify([url, options.sort()]);
    const { value, cached } = await this.#liveCache.getOrLoad(key, () =>
      this.#limiter.run(async () => {
        const result = await this.options.selectOnPage(url, selected);
        if (!result.ok) throw new PageLoadError(result.reason);
        return { snapshot: result.snapshot, fetchedAt: new Date().toISOString() };
      }),
    );
    return { data: value.snapshot, meta: { cached, fetchedAt: value.fetchedAt } };
  }
}
