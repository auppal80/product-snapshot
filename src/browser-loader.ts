import { chromium, type Browser, type LaunchOptions, type Page } from "playwright";
import { parseHttpUrl, readPage, toSnapshot } from "./enrich.js";
import { fetchPage } from "./fetch-page.js";
import { selectOnPage, type LiveResult } from "./live-selection.js";
import type { LoadOptions, PageLoader, PageResult, ProductSnapshot, Selected, Selection } from "./types.js";

const SKIPPED_RESOURCES = new Set(["image", "media", "font"]);
const JSON_LD = 'script[type="application/ld+json"]';

export type SelectResult = { ok: true; snapshot: ProductSnapshot } | (PageResult & { ok: false });

export interface BrowserLoader {
  load: PageLoader;
  /** Chooses the options on the page itself and reports the price and availability it then shows. */
  select(url: string, selected: Selected): Promise<SelectResult>;
  close(): Promise<void>;
}

export interface BrowserLoaderOptions extends LoadOptions {
  /**
   * An installed browser to use instead of the one Playwright downloads: a channel
   * such as "chrome", or the full path of a Chrome or Chromium program.
   */
  browser?: string | undefined;
  /** Limit for running the page's scripts, on top of `timeoutMs` for the download. Default 10000. */
  renderTimeoutMs?: number;
  /** How long to wait for scripts to add JSON-LD once the page has loaded. Default 3000. */
  dataTimeoutMs?: number;
}

/**
 * Opens pages in headless Chromium, for sites that need JavaScript.
 *
 * The document itself is downloaded by `fetchPage`, so its limits, retries and URL checks
 * apply here too. The browser may then request only URLs that pass `allowUrl`.
 */
export function createBrowserLoader(options: BrowserLoaderOptions = {}): BrowserLoader {
  let browser: Promise<Browser> | null = null;

  async function getBrowser(): Promise<Browser> {
    if (browser && !(await browser.then((b) => b.isConnected(), () => false))) browser = null;
    return (browser ??= chromium.launch(launchOptions(options.browser)));
  }

  async function withPage<T>(
    url: string,
    use: (page: Page, url: string, blockedHosts: Set<string>) => Promise<T>,
  ): Promise<T | (PageResult & { ok: false })> {
    const document = await fetchPage(url, options);
    if (!document.ok) return document;
    try {
      const context = await (await getBrowser()).newContext({ serviceWorkers: "block" });
      try {
        const page = await context.newPage();
        const blockedHosts = new Set<string>();
        await restrictRequests(page, document.html, options.allowUrl ?? (() => true), blockedHosts);
        await page.goto(document.url, { waitUntil: "load", timeout: options.renderTimeoutMs ?? 10_000 });
        return await use(page, document.url, blockedHosts);
      } finally {
        await context.close();
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message.split("\n")[0] : String(error);
      return {
        ok: false,
        url: document.url,
        reason: { code: "fetch_failed", message: `The page could not be used in the browser: ${detail}` },
      };
    }
  }

  return {
    load: (url) =>
      withPage(url, async (page, finalUrl) => {
        await page
          .waitForSelector(JSON_LD, { state: "attached", timeout: options.dataTimeoutMs ?? 3_000 })
          .catch(() => null); // No JSON-LD appeared; the page may still have meta tags.
        return { ok: true as const, url: finalUrl, html: await page.content() };
      }),
    async select(url, selected) {
      const requested = parseHttpUrl(url);
      if (Object.keys(selected).length === 0) throw new TypeError("selected must name at least one option");
      return withPage(requested, async (page, finalUrl, blockedHosts) => {
        const live = await selectOnPage(page, selected);
        const published = toSnapshot(readPage(await page.content(), finalUrl), selected, requested);
        return { ok: true as const, snapshot: withLiveResult(published, live, blockedHosts) };
      });
    },
    async close() {
      const running = browser;
      browser = null;
      await running?.then((b) => b.close(), () => undefined);
    },
  };
}

export function launchOptions(browser: string | undefined): LaunchOptions {
  if (!browser) return {};
  return /[\\/]/.test(browser) ? { executablePath: browser } : { channel: browser };
}

/** Keeps the published product details, but takes the selection from what the page showed. */
function withLiveResult(published: ProductSnapshot, live: LiveResult, blockedHosts: Set<string>): ProductSnapshot {
  const warnings = [...published.warnings];
  const before = published.selection;
  if (before.status !== "unknown" && live.status !== "unknown" && before.status !== live.status) {
    warnings.push(`The page's product data says ${before.status}, but the page itself shows ${live.status}.`);
  }
  if (blockedHosts.size > 0) {
    warnings.push(`Blocked data requests to hosts that are not allowed: ${[...blockedHosts].sort().join(", ")}.`);
  }

  const selection: Selection = {
    status: live.status,
    reason: { code: live.code, message: live.message },
    variant: live.chosen && {
      name: before.variant?.name ?? published.product?.name ?? null,
      sku: before.variant?.sku ?? null,
      gtin: before.variant?.gtin ?? null,
      url: before.variant?.url ?? null,
      images: before.variant?.images ?? [],
      attributes: { ...before.variant?.attributes, ...live.chosen },
      offers: [
        {
          price: live.price,
          highPrice: null,
          currency: live.price === null ? null : (live.currency ?? published.product?.priceRange?.currency ?? null),
          availability: live.status === "in_stock" ? "InStock" : live.status === "out_of_stock" ? "OutOfStock" : null,
          url: null,
          seller: null,
        },
      ],
    },
  };
  return { ...published, selection, warnings };
}

async function restrictRequests(
  page: Page,
  html: string,
  allowUrl: (url: URL) => boolean,
  blockedHosts: Set<string>,
): Promise<void> {
  let documentServed = false;
  await page.routeWebSocket(/.*/, (socket) => socket.close());
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (request.isNavigationRequest()) {
      // Only the first navigation is answered: no frames, no script redirects.
      if (documentServed) return route.abort();
      documentServed = true;
      return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html });
    }
    const url = new URL(request.url());
    if (SKIPPED_RESOURCES.has(request.resourceType()) || !allowUrl(url)) {
      if (["fetch", "xhr"].includes(request.resourceType())) blockedHosts.add(url.host);
      return route.abort("blockedbyclient");
    }
    try {
      // Playwright does not route redirect targets, so redirects are refused instead of followed.
      const response = await route.fetch({ maxRedirects: 0 });
      if (response.status() >= 300 && response.status() < 400) return await route.abort();
      return await route.fulfill({ response });
    } catch {
      await route.abort().catch(() => undefined); // The page may already be closed.
    }
  });
}
