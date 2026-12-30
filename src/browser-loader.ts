import { chromium, type Browser, type Page } from "playwright";
import { fetchPage } from "./fetch-page.js";
import type { LoadOptions, PageLoader } from "./types.js";

const SKIPPED_RESOURCES = new Set(["image", "media", "font"]);
const JSON_LD = 'script[type="application/ld+json"]';

export interface BrowserLoader {
  load: PageLoader;
  close(): Promise<void>;
}

export interface BrowserLoaderOptions extends LoadOptions {
  /** Limit for running the page's scripts, on top of `timeoutMs` for the download. Default 10000. */
  renderTimeoutMs?: number;
  /** How long to wait for scripts to add JSON-LD once the page has loaded. Default 3000. */
  dataTimeoutMs?: number;
}

/**
 * Loads pages in headless Chromium, for sites that add their product data with JavaScript.
 *
 * The document itself is downloaded by `fetchPage`, so its limits, retries and URL checks
 * apply here too. The browser may then request only URLs that pass `allowUrl`.
 */
export function createBrowserLoader(options: BrowserLoaderOptions = {}): BrowserLoader {
  let browser: Promise<Browser> | null = null;

  async function getBrowser(): Promise<Browser> {
    if (browser && !(await browser.then((b) => b.isConnected(), () => false))) browser = null;
    return (browser ??= chromium.launch());
  }

  return {
    async load(url) {
      const document = await fetchPage(url, options);
      if (!document.ok) return document;
      try {
        const context = await (await getBrowser()).newContext({ serviceWorkers: "block" });
        try {
          const page = await context.newPage();
          await restrictRequests(page, document.html, options.allowUrl ?? (() => true));
          await page.goto(document.url, { waitUntil: "load", timeout: options.renderTimeoutMs ?? 10_000 });
          await page
            .waitForSelector(JSON_LD, { state: "attached", timeout: options.dataTimeoutMs ?? 3_000 })
            .catch(() => null); // No JSON-LD appeared; the page may still have meta tags.
          return { ok: true, url: document.url, html: await page.content() };
        } finally {
          await context.close();
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message.split("\n")[0] : String(error);
        return {
          ok: false,
          url: document.url,
          reason: { code: "fetch_failed", message: `The page could not be rendered: ${detail}` },
        };
      }
    },
    async close() {
      const running = browser;
      browser = null;
      await running?.then((b) => b.close(), () => undefined);
    },
  };
}

async function restrictRequests(page: Page, html: string, allowUrl: (url: URL) => boolean): Promise<void> {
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
    if (SKIPPED_RESOURCES.has(request.resourceType()) || !allowUrl(new URL(request.url()))) {
      return route.abort();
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
