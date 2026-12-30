import { readFileSync } from "node:fs";
import { enrichHtml } from "../src/index.js";
import type { ProductSnapshot, Selected } from "../src/index.js";

export const PAGE_URL = "https://shop.example/p/1";

export function fixture(name: string): string {
  return readFileSync(new URL(`../fixtures/${name}.html`, import.meta.url), "utf8");
}

export function pageWith(...blocks: unknown[]): string {
  return blocks.map((b) => `<script type="application/ld+json">${JSON.stringify(b)}</script>`).join("\n");
}

export function readJsonLd(data: unknown, selected?: Selected, url = PAGE_URL): ProductSnapshot {
  return enrichHtml(pageWith(data), url, selected);
}

export function variant(color: string | undefined, size: string | undefined, availability?: string) {
  return { "@type": "Product", color, size, offers: { "@type": "Offer", price: 10, priceCurrency: "USD", availability } };
}

export function group(...hasVariant: unknown[]) {
  return { "@type": "ProductGroup", name: "Shirt", hasVariant };
}
