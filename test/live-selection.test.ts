import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBrowserLoader, type BrowserLoader, type Selected } from "../src/index.js";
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

async function choose(page: string, selected: Selected) {
  const result = await browser.select(`${store.origin}/${page}`, selected);
  if (!result.ok) throw new Error(result.reason.message);
  const { selection, product, warnings } = result.snapshot;
  const offer = selection.variant?.offers[0];
  return { status: selection.status, code: selection.reason.code, price: offer?.price, currency: offer?.currency, product, warnings };
}

describe.concurrent("choosing options in the browser", () => {
  it.each<[string, Selected, object]>([
    ["swatch-store", { color: "Blue", size: "M" }, { status: "in_stock", price: 55, currency: "USD" }],
    ["swatch-store", { size: "M", color: "Red" }, { status: "out_of_stock", code: "shown_out_of_stock", price: 50 }],
    ["swatch-store", { color: "Red", size: "small" }, { status: "in_stock", price: 50 }],
    ["swatch-store", { color: "Green", size: "S" }, { status: "not_offered" }],
    ["swatch-store", { color: "Blue", size: "L" }, { status: "unknown", code: "option_disabled" }],
    ["swatch-store", { color: "Blue" }, { status: "unknown", code: "more_options_needed" }],
    ["swatch-store", { fabric: "Wool" }, { status: "unknown", code: "option_control_not_found" }],
    ["dropdown-store", { size: 8, color: "Tan" }, { status: "in_stock", price: 130, currency: "GBP" }],
    ["dropdown-store", { color: "Black", size: "9" }, { status: "out_of_stock", price: 120 }],
    ["dropdown-store", { color: "Tan", size: "9" }, { status: "not_offered", code: "combination_not_listed" }],
  ])("%s %j", { timeout: 30_000 }, async (page, selected, expected) => {
    expect(await choose(page, selected)).toMatchObject(expected);
  });
});

it("keeps the published details and never clicks the buy button", async () => {
  const { product, warnings } = await choose("dropdown-store", { color: "Tan", size: "8" });
  expect(product).toMatchObject({ name: "Cinder Boots", description: "Leather walking boots." });
  expect(warnings).toEqual([]);
  expect(store.requests).not.toContain("/cart-was-clicked");
}, 30_000);
