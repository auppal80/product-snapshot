import { afterAll, beforeAll, expect, it } from "vitest";
import { createBrowserLoader, enrich, type BrowserLoader } from "../src/index.js";
import { startDemoStore } from "../scripts/demo-store.mjs";

// Needs Chromium (npx playwright install chromium), or SNAPSHOT_BROWSER=chrome to use installed Chrome
let store: Awaited<ReturnType<typeof startDemoStore>>;
let browser: BrowserLoader;

beforeAll(async () => {
  store = await startDemoStore();
  browser = createBrowserLoader({
    allowUrl: (url) => url.host === store.host,
    browser: process.env["SNAPSHOT_BROWSER"],
  });
});
afterAll(async () => {
  await browser.close();
  await store.close();
});

it("reads product data that only exists after JavaScript runs", async () => {
  const url = `${store.origin}/client-rendered`;
  expect((await enrich(url)).selection.reason.code).toBe("no_product_data");
  const rendered = await enrich(url, {}, { loadPage: browser.load });
  expect(rendered).toMatchObject({ product: { name: "Orchard Stool" }, selection: { status: "in_stock" } });
}, 30_000);

it("applies the same URL rules as the plain loader", async () => {
  const result = await browser.load(`${store.origin}/leaves-site`);
  expect(result).toMatchObject({ ok: false, reason: { code: "url_not_allowed" } });
});
