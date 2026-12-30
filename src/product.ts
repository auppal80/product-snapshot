import { Graph, asList, hasType, isObject, schemaName, text, type JsonObject } from "./jsonld.js";
import { comparableValue, optionKey } from "./normalize.js";
import type { Offer, PriceRange, ProductDetails, Variant } from "./types.js";
import { pageKey, pathKey, resolveUrl } from "./url.js";

export interface FoundProduct {
  details: ProductDetails;
  /** True when the page publishes a variant list (`hasVariant`), so absence from it means something. */
  hasVariantList: boolean;
}

export type FindResult =
  | { kind: "found"; product: FoundProduct }
  | { kind: "none" }
  | { kind: "multiple"; count: number };

/** One product on the page, before its details are read. */
interface Candidate {
  node: JsonObject;
  /** Nodes describing individual variants. Empty for a plain product. */
  members: JsonObject[];
  isGroup: boolean;
  hasVariantList: boolean;
  isMain: boolean;
}

export function findProduct(blocks: unknown[], pageUrl: string): FindResult {
  const graph = new Graph(blocks);
  const candidates = groupVariants(graph, collectRoots(graph));
  if (candidates.length === 0) return { kind: "none" };

  const chosen = chooseCandidate(graph, candidates, pageUrl);
  if (!chosen) return { kind: "multiple", count: candidates.length };
  return {
    kind: "found",
    product: { details: readDetails(graph, chosen, pageUrl), hasVariantList: chosen.hasVariantList },
  };
}

/**
 * Finds products the page is about. Only top-level items, `@graph` and `mainEntity`
 * are searched, so related items, list entries and reviewed items are not picked up.
 */
function collectRoots(graph: Graph): Map<JsonObject, { isMain: boolean }> {
  const roots = new Map<JsonObject, { isMain: boolean }>();
  const seen = new Set<JsonObject>();

  function visit(value: unknown, isMain: boolean): void {
    for (const node of graph.objects(value)) {
      if (hasType(node, "Product") || hasType(node, "ProductGroup")) {
        roots.set(node, { isMain: isMain || (roots.get(node)?.isMain ?? false) });
      }
      if (seen.has(node)) continue;
      seen.add(node);
      visit(node["@graph"], false);
      visit(node["mainEntity"], true);
    }
  }
  for (const block of graph.blocks) visit(block, false);
  return roots;
}

/** Joins variants to their group, whichever side of the relation the page declares. */
function groupVariants(graph: Graph, roots: Map<JsonObject, { isMain: boolean }>): Candidate[] {
  const candidates: Candidate[] = [];
  const claimed = new Set<JsonObject>();
  const byKey = new Map<string, Candidate>();

  function addGroup(node: JsonObject, isMain: boolean): Candidate {
    const members = graph.objects(node["hasVariant"]);
    for (const member of members) claimed.add(member);
    const group: Candidate = {
      node,
      members,
      isGroup: true,
      hasVariantList: asList(node["hasVariant"]).length > 0,
      isMain,
    };
    candidates.push(group);
    for (const key of groupKeys(node)) if (!byKey.has(key)) byKey.set(key, group);
    return group;
  }

  for (const [node, { isMain }] of roots) {
    if (hasType(node, "ProductGroup") || asList(node["hasVariant"]).length > 0) addGroup(node, isMain);
  }

  for (const [node, { isMain }] of roots) {
    if (claimed.has(node) || candidates.some((c) => c.node === node)) continue;
    const groupId = text(node["inProductGroupWithID"]);
    const parent =
      graph.objects(node["isVariantOf"])[0] ??
      (groupId ? { "@type": "ProductGroup", productGroupID: groupId } : null);
    if (!parent) {
      candidates.push({ node, members: [], isGroup: false, hasVariantList: false, isMain });
      continue;
    }
    const keys = groupKeys(parent);
    if (groupId) keys.push(`group:${groupId}`);
    const known = keys.map((key) => byKey.get(key)).find((group) => group !== undefined);
    const group = known ?? addGroup(parent, isMain);
    group.isMain ||= isMain;
    if (!group.members.some((member) => isSameItem(member, node))) group.members.push(node);
  }
  return candidates;
}

function groupKeys(node: JsonObject): string[] {
  const keys: string[] = [];
  if (typeof node["@id"] === "string") keys.push(`id:${node["@id"]}`);
  const groupId = text(node["productGroupID"]);
  if (groupId) keys.push(`group:${groupId}`);
  const name = text(node["name"]);
  if (keys.length === 0 && name) keys.push(`name:${name}`);
  return keys;
}

function isSameItem(a: JsonObject, b: JsonObject): boolean {
  if (a === b) return true;
  return ["@id", "sku"].some((key) => {
    const value = text(a[key]);
    return value !== null && value === text(b[key]);
  });
}

/** Picks the product the page is about, or null when that would be a guess. */
function chooseCandidate(graph: Graph, all: Candidate[], pageUrl: string): Candidate | null {
  let left = all;
  const narrow = (test: (candidate: Candidate) => boolean): void => {
    if (left.length < 2) return;
    const kept = left.filter(test);
    if (kept.length > 0) left = kept;
  };

  const urls = new Map(all.map((c) => [c, candidateUrls(graph, c, pageUrl)]));
  narrow((c) => urls.get(c)!.some((url) => pageKey(url) === pageKey(pageUrl)));
  narrow((c) => urls.get(c)!.some((url) => pathKey(url) === pathKey(pageUrl)));
  narrow((c) => c.isMain);
  if (left.length === 1) return left[0]!;

  // The same product described more than once, usually by separate plugins or once per variant.
  const names = new Set(left.map((c) => text(c.node["name"])?.toLowerCase() ?? null));
  if (names.size !== 1 || names.has(null)) return null;
  narrow((c) => c.isGroup);
  narrow((c) => c.isGroup || graph.objects(c.node["offers"]).length > 0);
  if (left.length === 1) return left[0]!;
  if (left.some((c) => c.isGroup)) return null;
  return {
    node: left[0]!.node,
    members: left.map((c) => c.node),
    isGroup: true,
    hasVariantList: false,
    isMain: true,
  };
}

function candidateUrls(graph: Graph, { node, members }: Candidate, base: string): string[] {
  return [node, ...members]
    .flatMap((item) => [item["url"], ...graph.objects(item["offers"]).map((offer) => offer["url"])])
    .flatMap((url) => resolveUrl(url, base) ?? []);
}

function readDetails(graph: Graph, { node, members }: Candidate, base: string): ProductDetails {
  const variants =
    members.length > 0 ? readGroupVariants(graph, node, members, base) : readPlainVariants(graph, node, base);
  const first = members[0];
  return {
    name: text(node["name"]) ?? text(first?.["name"]),
    description: text(node["description"]) ?? text(first?.["description"]),
    brand: nameOf(graph, node["brand"]) ?? nameOf(graph, first?.["brand"]),
    sku: text(node["sku"]),
    gtin: gtinOf(node),
    mpn: text(node["mpn"]),
    url: resolveUrl(node["url"], base),
    images: firstNonEmpty(imagesOf(graph, node, base), ...variants.map((v) => v.images)),
    priceRange: priceRangeOf(variants),
    options: optionsOf(variants),
    variants,
  };
}

function readGroupVariants(graph: Graph, group: JsonObject, members: JsonObject[], base: string): Variant[] {
  const variesBy = asList(group["variesBy"]).flatMap((v) => schemaName(v) ?? []);
  const variants = members.map((node) => readVariant(graph, node, node["offers"], base, variesBy));

  // A value stated once on the group ("material: Cotton") holds for every variant,
  // unless it is something the variants differ in.
  const varying = new Set([...variesBy.map(optionKey), ...variants.flatMap((v) => Object.keys(v.attributes))]);
  const shared = Object.entries(attributesOf(graph, group, variesBy)).filter(([key]) => !varying.has(key));
  for (const variant of variants) Object.assign(variant.attributes, Object.fromEntries(shared));
  return variants;
}

/** A product without a group is one variant, unless each of its offers sells a different item. */
function readPlainVariants(graph: Graph, node: JsonObject, base: string): Variant[] {
  const offers = flattenOffers(graph, node["offers"]);
  const items = offers.map((offer) => {
    const item = graph.objects(offer["itemOffered"])[0];
    return item && !isSameItem(item, node) ? item : null;
  });
  const ids = offers.map((offer, i) => text(offer["sku"]) ?? text(items[i]?.["sku"]) ?? text(items[i]?.["@id"]));
  const distinct = !ids.includes(null) && new Set(ids).size === offers.length;
  const separateItems = offers.length > 1 && (distinct || items.every((item) => item !== null));
  if (!separateItems) return [readVariant(graph, node, node["offers"], base)];

  return offers.map((offer, i) =>
    readVariant(
      graph,
      { name: offer["name"], sku: offer["sku"], url: offer["url"], image: offer["image"], ...items[i] },
      offer,
      base,
    ),
  );
}

function readVariant(
  graph: Graph,
  node: JsonObject,
  offerValue: unknown,
  base: string,
  variesBy: string[] = [],
): Variant {
  const offers = flattenOffers(graph, offerValue).map((offer) => readOffer(graph, offer, base));
  return {
    name: text(node["name"]),
    sku: text(node["sku"]),
    gtin: gtinOf(node),
    url: resolveUrl(node["url"], base) ?? offers.find((offer) => offer.url)?.url ?? null,
    images: imagesOf(graph, node, base),
    attributes: attributesOf(graph, node, variesBy),
    offers,
  };
}

function attributesOf(graph: Graph, node: JsonObject, variesBy: string[]): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const property of new Set(["color", "size", "material", "pattern", ...variesBy])) {
    const values = asList(node[property]);
    // Several values are ambiguous (two-tone item, or a list of choices?), so state nothing.
    const value = values.length === 1 ? (text(values[0]) ?? nameOf(graph, values[0])) : null;
    if (value) attributes[optionKey(property)] = value;
  }

  const extra = new Map<string, Set<string>>();
  for (const property of graph.objects(node["additionalProperty"])) {
    const key = optionKey(text(property["name"]) ?? "");
    const value = text(property["value"]);
    if (!key || !value || Object.hasOwn(attributes, key)) continue;
    extra.set(key, (extra.get(key) ?? new Set()).add(value));
  }
  for (const [key, values] of extra) {
    if (values.size === 1) attributes[key] = [...values][0]!;
  }
  return attributes;
}

/** Replaces an AggregateOffer by the individual offers inside it, when it has any. */
function flattenOffers(graph: Graph, value: unknown): JsonObject[] {
  return graph.objects(value).flatMap((offer) => {
    const inner = graph.objects(offer["offers"]);
    return inner.length > 0
      ? inner.map((item) => ({ priceCurrency: offer["priceCurrency"], ...item }))
      : [offer];
  });
}

function readOffer(graph: Graph, offer: JsonObject, base: string): Offer {
  const spec = graph.objects(offer["priceSpecification"]).find(isSellingPrice);
  const low = parsePrice(offer["price"]) ?? parsePrice(offer["lowPrice"]) ?? parsePrice(spec?.["price"]);
  const high = parsePrice(offer["highPrice"]);
  return {
    price: low ?? high,
    highPrice: low !== null && high !== null && high > low ? high : null,
    currency: text(offer["priceCurrency"]) ?? text(spec?.["priceCurrency"]),
    availability: schemaName(asList(offer["availability"])[0]),
    url: resolveUrl(offer["url"], base),
    seller: nameOf(graph, offer["seller"]),
  };
}

/** Leaves out list prices, member prices and prices per unit such as "per 100 g". */
function isSellingPrice(spec: JsonObject): boolean {
  const type = schemaName(spec["priceType"]);
  return (type === null || type === "SalePrice") && !spec["referenceQuantity"] && !spec["validForMemberTier"];
}

/** Accepts 1299.5, "1299.50" and "1,299.50". Other formats are ambiguous, so they give null. */
export function parsePrice(value: unknown): number | null {
  const raw = text(value);
  if (!raw || !/^(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(raw)) return null;
  return Number(raw.replaceAll(",", ""));
}

function priceRangeOf(variants: Variant[]): PriceRange | null {
  const priced = variants.flatMap((v) => v.offers).filter((offer) => offer.price !== null);
  if (priced.length === 0 || new Set(priced.map((offer) => offer.currency)).size > 1) return null;
  return {
    low: Math.min(...priced.map((offer) => offer.price!)),
    high: Math.max(...priced.map((offer) => offer.highPrice ?? offer.price!)),
    currency: priced[0]!.currency,
  };
}

function optionsOf(variants: Variant[]): Record<string, string[]> {
  const values = new Map<string, Map<string, string>>();
  for (const { attributes } of variants) {
    for (const [key, value] of Object.entries(attributes)) {
      const known = values.get(key) ?? new Map<string, string>();
      const comparable = comparableValue(key, value);
      if (!known.has(comparable)) known.set(comparable, value);
      values.set(key, known);
    }
  }
  return Object.fromEntries([...values].map(([key, known]) => [key, [...known.values()]]));
}

function nameOf(graph: Graph, value: unknown): string | null {
  const first = asList(value)[0];
  return isObject(first) ? text(graph.resolve(first)["name"]) : text(first);
}

function gtinOf(node: JsonObject): string | null {
  for (const key of ["gtin", "gtin14", "gtin13", "gtin12", "gtin8"]) {
    const value = text(node[key]);
    if (value) return value;
  }
  return null;
}

function imagesOf(graph: Graph, node: JsonObject, base: string): string[] {
  const urls = asList(node["image"]).flatMap((image) => {
    const source = isObject(image) ? graph.resolve(image) : null;
    return resolveUrl(source ? (source["contentUrl"] ?? source["url"]) : image, base) ?? [];
  });
  return [...new Set(urls)];
}

function firstNonEmpty(...lists: string[][]): string[] {
  return lists.find((list) => list.length > 0) ?? [];
}
