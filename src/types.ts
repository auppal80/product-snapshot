export type VariantStatus = "in_stock" | "out_of_stock" | "not_offered" | "unknown";

/** Stable, machine-readable explanation for a status. */
export type ReasonCode =
  // in_stock / out_of_stock
  | "listed_in_stock"
  | "listed_out_of_stock"
  // the same, seen on the page after choosing the options in a browser
  | "shown_in_stock"
  | "shown_out_of_stock"
  // not_offered
  | "discontinued"
  | "value_not_listed"
  | "combination_not_listed"
  // unknown: the page was read, but does not settle the question
  | "availability_missing"
  | "availability_inconclusive"
  | "variants_disagree"
  | "option_not_described"
  | "variant_data_incomplete"
  | "variant_list_not_published"
  // unknown: the options could not be chosen on the page, or the result was not clear
  | "option_control_not_found"
  | "option_disabled"
  | "selection_not_confirmed"
  | "more_options_needed"
  | "page_not_settled"
  // unknown: no usable product data
  | "multiple_products"
  | "no_product_data"
  | "invalid_json_ld"
  | "not_html"
  | "http_error"
  | "fetch_failed"
  | "url_not_allowed";

export interface Reason {
  code: ReasonCode;
  /** One sentence for people. Wording may change between versions; the code will not. */
  message: string;
}

/** Chosen options, e.g. `{ color: "Red", size: "M" }`. `sku` is accepted as an option too. */
export type Selected = Readonly<Record<string, string | number>>;

export interface Offer {
  /** The price, or the lowest price when the page gives a range. */
  price: number | null;
  /** Set only when the page gives a range. */
  highPrice: number | null;
  currency: string | null;
  /** schema.org ItemAvailability name without its URL prefix, e.g. "InStock". */
  availability: string | null;
  url: string | null;
  seller: string | null;
}

export interface Variant {
  name: string | null;
  sku: string | null;
  gtin: string | null;
  url: string | null;
  images: string[];
  /** Keys are normalized: lower case, no spaces, "colour" becomes "color". */
  attributes: Record<string, string>;
  offers: Offer[];
}

export interface PriceRange {
  low: number;
  high: number;
  currency: string | null;
}

export interface ProductDetails {
  name: string | null;
  description: string | null;
  brand: string | null;
  sku: string | null;
  gtin: string | null;
  mpn: string | null;
  url: string | null;
  images: string[];
  /** Null when there are no prices, or when they are in different currencies. */
  priceRange: PriceRange | null;
  /** Every option value found on the variants, e.g. `{ color: ["Red", "Blue"], size: ["M"] }`. */
  options: Record<string, string[]>;
  /** A product without variants has exactly one entry. */
  variants: Variant[];
}

export interface Selection {
  status: VariantStatus;
  reason: Reason;
  /** The variant the status is about; null when none, or more than one, matched. */
  variant: Variant | null;
}

export interface ProductSnapshot {
  /** Final page URL, after redirects. */
  url: string;
  product: ProductDetails | null;
  /** Where the details came from; null when there is no product. */
  source: "json-ld" | "meta-tags" | null;
  selection: Selection;
  /** Problems that did not stop the page from being read. */
  warnings: string[];
}

export interface LoadOptions {
  /** Replaces the global `fetch`, for tests or proxies. */
  fetch?: typeof globalThis.fetch;
  headers?: Record<string, string>;
  /** Limit for the whole load: every attempt, redirect and the body. Default 15000. */
  timeoutMs?: number;
  /** Extra attempts after a network error or HTTP 429, 502, 503 or 504. Default 2. */
  retries?: number;
  /** Wait before the first retry; doubles each time. Default 250. */
  retryDelayMs?: number;
  /** Largest body to read. Default 5 MiB. */
  maxBytes?: number;
  /** Checked for the URL and for every redirect. Default: any http(s) URL. */
  allowUrl?: (url: URL) => boolean;
  signal?: AbortSignal;
}

export type PageResult =
  | { ok: true; url: string; html: string }
  | { ok: false; url: string; reason: Reason };

export type PageLoader = (url: string) => Promise<PageResult>;

export interface EnrichOptions extends LoadOptions {
  /** Replaces the plain HTTP loader, e.g. with one that renders in a browser. */
  loadPage?: PageLoader;
}
