import { fetchPage } from "./fetch-page.js";
import { extractJsonLd } from "./jsonld.js";
import { findMetaProduct } from "./meta-tags.js";
import { findProduct, type FoundProduct } from "./product.js";
import { resolveSelection } from "./selection.js";
import type { EnrichOptions, ProductSnapshot, Reason, Selected } from "./types.js";

/** What a page says about its product, before any variant is selected. */
export type PageReading = { url: string; warnings: string[] } & (
  | { product: FoundProduct; source: "json-ld" | "meta-tags" }
  | { product: null; source: null; reason: Reason }
);

/**
 * Loads a product page and reports its details and the selected variant's status.
 *
 * Problems with the page itself (network, HTTP errors, missing data) give status
 * "unknown" with a reason. Throws only for an invalid URL or when `options.signal` aborts.
 */
export async function enrich(
  url: string,
  selected: Selected = {},
  options: EnrichOptions = {},
): Promise<ProductSnapshot> {
  const requested = parseHttpUrl(url);
  const page = await (options.loadPage?.(requested) ?? fetchPage(requested, options));
  const reading: PageReading = page.ok
    ? readPage(page.html, page.url)
    : { url: page.url, product: null, source: null, reason: page.reason, warnings: [] };
  return toSnapshot(reading, selected, requested);
}

/** Same as `enrich`, for HTML you already have. Makes no network request. */
export function enrichHtml(html: string, url: string, selected: Selected = {}): ProductSnapshot {
  const pageUrl = parseHttpUrl(url);
  return toSnapshot(readPage(html, pageUrl), selected, pageUrl);
}

export function readPage(html: string, url: string): PageReading {
  const { blocks, invalidBlocks } = extractJsonLd(html);
  const warnings = invalidBlocks > 0 ? [`Skipped ${invalidBlocks} JSON-LD block(s) that are not valid JSON.`] : [];

  const result = findProduct(blocks, url);
  if (result.kind === "found") return { url, product: result.product, source: "json-ld", warnings };
  if (result.kind === "multiple") {
    const message = `The page describes ${result.count} products and does not say which one it is about.`;
    return { url, product: null, source: null, reason: { code: "multiple_products", message }, warnings };
  }

  const fallback = findMetaProduct(html, url);
  if (fallback) return { url, product: fallback, source: "meta-tags", warnings };
  const reason: Reason =
    invalidBlocks > 0
      ? { code: "invalid_json_ld", message: "No product found, and some of the page's JSON-LD is not valid JSON." }
      : { code: "no_product_data", message: "The page's HTML has no product data in JSON-LD or meta tags." };
  return { url, product: null, source: null, reason, warnings };
}

export function toSnapshot(reading: PageReading, selected: Selected, requestedUrl: string): ProductSnapshot {
  const { url, source, warnings } = reading;
  if (!reading.product) {
    const selection = { status: "unknown", reason: reading.reason, variant: null } as const;
    return { url, product: null, source, selection, warnings };
  }
  const selection = resolveSelection(reading.product, selected, [requestedUrl, url]);
  return { url, product: reading.product.details, source, selection, warnings };
}

/** Returns the normalized URL, or throws a TypeError unless it is absolute http(s). */
export function parseHttpUrl(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (url?.protocol !== "http:" && url?.protocol !== "https:") {
    throw new TypeError("url must be an absolute http(s) URL");
  }
  return url.href;
}
