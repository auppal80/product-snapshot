import { parseHttpUrl, readPage, toSnapshot, type PageReading } from "../enrich.js";
import { Limiter } from "../limiter.js";
import { TtlCache } from "../ttl-cache.js";
import type { PageLoader, ProductSnapshot, Reason, Selected } from "../types.js";

export interface SnapshotRequest {
  url: string;
  selected?: Selected;
  render?: boolean;
}

export interface SnapshotResponse {
  data: ProductSnapshot;
  meta: { cached: boolean; fetchedAt: string };
}

export interface ServiceOptions {
  fetchPage: PageLoader;
  renderPage: PageLoader;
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
  readonly #limiter: Limiter;

  constructor(private readonly options: ServiceOptions) {
    this.#cache = new TtlCache({ ttlMs: options.cacheTtlMs, maxEntries: options.cacheMaxEntries });
    this.#limiter = new Limiter(options.maxConcurrentLoads, options.maxQueuedLoads);
  }

  async snapshot({ url, selected = {}, render = false }: SnapshotRequest): Promise<SnapshotResponse> {
    const requested = parseHttpUrl(url);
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
}
