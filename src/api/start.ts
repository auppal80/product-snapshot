import type { FastifyInstance } from "fastify";
import { createBrowserLoader } from "../browser-loader.js";
import { fetchPage } from "../fetch-page.js";
import { buildApp } from "./app.js";
import type { Config } from "./config.js";
import { SnapshotService } from "./service.js";

/** Wires the real loaders to the API and starts listening. Closing the app closes the browser. */
export async function startApi(config: Config, { logger = true } = {}): Promise<FastifyInstance> {
  const allowUrl = (url: URL): boolean => config.allowedHosts.has(url.host);
  const browser = createBrowserLoader({ allowUrl, browser: config.browser });
  const service = new SnapshotService({
    fetchPage: (url) => fetchPage(url, { allowUrl }),
    renderPage: browser.load,
    selectOnPage: browser.select,
    cacheTtlMs: config.cacheTtlMs,
    cacheMaxEntries: 500,
    maxConcurrentLoads: config.maxConcurrentLoads,
    maxQueuedLoads: 50,
  });
  const app = buildApp(service, { logger });
  app.addHook("onClose", () => browser.close());
  await app.listen({ host: config.host, port: config.port });
  return app;
}
