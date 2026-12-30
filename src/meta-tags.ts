import { Parser } from "htmlparser2";
import { text } from "./jsonld.js";
import { parsePrice, type FoundProduct } from "./product.js";
import type { Offer } from "./types.js";
import { resolveUrl } from "./url.js";

const AVAILABILITY: Record<string, string> = {
  instock: "InStock",
  outofstock: "OutOfStock",
  oos: "OutOfStock",
  preorder: "PreOrder",
  backorder: "BackOrder",
  discontinued: "Discontinued",
};

/**
 * Fallback for pages without JSON-LD: reads Open Graph and product meta tags.
 * They describe one item and never list variants, so they cannot show that something is not offered.
 */
export function findMetaProduct(html: string, base: string): FoundProduct | null {
  const meta = readMeta(html);
  const first = (...names: string[]): string | null =>
    names.map((name) => text(meta.get(name))).find((value) => value !== null) ?? null;

  const amount = first("product:price:amount", "og:price:amount");
  const isProduct = /^(og:)?product(\.item)?$/i.test(first("og:type") ?? "") || amount !== null;
  const name = first("og:title");
  if (!isProduct || !name) return null;

  const rawAvailability = first("product:availability", "og:availability");
  const availabilityKey = rawAvailability?.toLowerCase().replace(/[\s_-]+/g, "") ?? "";
  const offer: Offer = {
    price: parsePrice(amount),
    highPrice: null,
    currency: first("product:price:currency", "og:price:currency"),
    availability: Object.hasOwn(AVAILABILITY, availabilityKey) ? AVAILABILITY[availabilityKey]! : rawAvailability,
    url: null,
    seller: null,
  };
  const attributes: Record<string, string> = {};
  for (const key of ["color", "size", "material", "pattern"]) {
    const values = meta.get(`product:${key}`) ?? [];
    const value = values.length === 1 ? text(values[0]) : null;
    if (value) attributes[key] = value;
  }
  const sku = first("product:retailer_item_id");
  const url = resolveUrl(first("og:url"), base);
  const images = [...new Set((meta.get("og:image") ?? []).flatMap((src) => resolveUrl(src, base) ?? []))];

  return {
    hasVariantList: false,
    details: {
      name,
      description: first("og:description", "description"),
      brand: first("product:brand", "og:brand"),
      sku,
      gtin: null,
      mpn: null,
      url,
      images,
      priceRange:
        offer.price === null ? null : { low: offer.price, high: offer.price, currency: offer.currency },
      options: Object.fromEntries(Object.entries(attributes).map(([key, value]) => [key, [value]])),
      variants: [{ name, sku, gtin: null, url, images, attributes, offers: [offer] }],
    },
  };
}

function readMeta(html: string): Map<string, string[]> {
  const meta = new Map<string, string[]>();
  const parser = new Parser({
    onopentag(tag, { property, name, content }) {
      const key = (property ?? name)?.trim().toLowerCase();
      if (tag !== "meta" || !key || !content) return;
      meta.set(key, [...(meta.get(key) ?? []), content]);
    },
  });
  parser.end(html);
  return meta;
}
