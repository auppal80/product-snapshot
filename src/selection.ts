import { comparableValue, optionKey } from "./normalize.js";
import type { FoundProduct } from "./product.js";
import type { ReasonCode, Selected, Selection, Variant, VariantStatus } from "./types.js";
import { pageKey } from "./url.js";

interface Verdict {
  status: VariantStatus;
  code: ReasonCode;
  message: string;
}

const STATUS_BY_AVAILABILITY: Record<string, VariantStatus> = {
  InStock: "in_stock",
  LimitedAvailability: "in_stock",
  OnlineOnly: "in_stock",
  OutOfStock: "out_of_stock",
  SoldOut: "out_of_stock",
  Discontinued: "not_offered",
};

/** `pageUrls` are the requested URL and, after a redirect, the final one. */
export function resolveSelection(product: FoundProduct, selected: Selected, pageUrls: string[]): Selection {
  const { variants } = product.details;
  const wanted = Object.entries(selected)
    .map(([name, value]) => ({ name, key: optionKey(name), value: String(value).trim() }))
    .filter((option) => option.key && option.value);

  if (wanted.length === 0) {
    const byUrl = variants.filter((v) => v.url && pageUrls.some((url) => pageKey(url) === pageKey(v.url!)));
    return judge(byUrl.length > 0 ? byUrl : variants);
  }

  const matches: Variant[] = [];
  let undecided = 0;
  for (const variant of variants) {
    const results = wanted.map(({ key, value }) => {
      const actual = valueOf(variant, key);
      return actual === null ? null : comparableValue(key, actual) === comparableValue(key, value);
    });
    if (results.includes(false)) continue;
    if (results.includes(null)) undecided++;
    else matches.push(variant);
  }
  if (matches.length > 0) return judge(matches);

  const label = wanted.map(({ name, value }) => `${name} "${value}"`).join(", ");
  const undescribed = wanted.find(({ key }) => variants.every((v) => valueOf(v, key) === null));
  if (undescribed) {
    return unresolved("option_not_described", `The page's product data does not describe "${undescribed.name}".`);
  }
  if (undecided > 0) {
    return unresolved(
      "variant_data_incomplete",
      `No variant is confirmed as ${label}, and ${undecided} listed without enough detail to rule out.`,
    );
  }
  if (!product.hasVariantList) {
    return unresolved(
      "variant_list_not_published",
      `The product data does not mention ${label}, but it does not claim to list every variant.`,
    );
  }

  for (const { name, key, value } of wanted) {
    const listed = new Map(
      variants.flatMap((v) => {
        const actual = valueOf(v, key);
        return actual === null ? [] : [[comparableValue(key, actual), actual] as const];
      }),
    );
    if (!listed.has(comparableValue(key, value))) {
      return {
        status: "not_offered",
        reason: {
          code: "value_not_listed",
          message: `${name} "${value}" is not among the listed values: ${[...listed.values()].join(", ")}.`,
        },
        variant: null,
      };
    }
  }
  return {
    status: "not_offered",
    reason: { code: "combination_not_listed", message: `No listed variant combines ${label}.` },
    variant: null,
  };
}

function valueOf(variant: Variant, key: string): string | null {
  if (key === "sku") return variant.sku;
  return Object.hasOwn(variant.attributes, key) ? variant.attributes[key]! : null;
}

function unresolved(code: ReasonCode, message: string): Selection {
  return { status: "unknown", reason: { code, message }, variant: null };
}

/** Several variants can match a partial selection. They give a status only if they all agree. */
function judge(matches: Variant[]): Selection {
  const verdicts = matches.map(judgeVariant);
  const first = verdicts[0]!;
  if (matches.length === 1) {
    return { status: first.status, reason: { code: first.code, message: first.message }, variant: matches[0]! };
  }
  if (verdicts.every((v) => v.status === first.status && v.code === first.code)) {
    return {
      status: first.status,
      reason: { code: first.code, message: `Same for all ${matches.length} matching variants: ${first.message}` },
      variant: null,
    };
  }
  return unresolved(
    "variants_disagree",
    `${matches.length} variants match and their availability differs; select more options.`,
  );
}

function judgeVariant({ offers }: Variant): Verdict {
  const statuses = offers.map(({ availability }) =>
    availability !== null && Object.hasOwn(STATUS_BY_AVAILABILITY, availability)
      ? STATUS_BY_AVAILABILITY[availability]!
      : "unknown",
  );
  const listed = [...new Set(offers.flatMap((offer) => offer.availability ?? []))].join(", ");

  // One seller having it is enough; it is unavailable only if every offer says so.
  if (statuses.includes("in_stock")) {
    return { status: "in_stock", code: "listed_in_stock", message: `The page lists availability ${listed}.` };
  }
  if (listed === "") {
    return {
      status: "unknown",
      code: "availability_missing",
      message: offers.length === 0 ? "The product data has no offer." : "The offer does not state availability.",
    };
  }
  if (statuses.every((status) => status === "not_offered")) {
    return { status: "not_offered", code: "discontinued", message: "The page lists it as Discontinued." };
  }
  if (!statuses.includes("unknown")) {
    return { status: "out_of_stock", code: "listed_out_of_stock", message: `The page lists availability ${listed}.` };
  }
  return {
    status: "unknown",
    code: "availability_inconclusive",
    message: `The page lists availability ${listed}, which does not settle whether it is in stock.`,
  };
}
