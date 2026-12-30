import { describe, expect, it } from "vitest";
import { enrichHtml } from "../src/index.js";
import { fixture, group, pageWith, readJsonLd, variant } from "./helpers.js";

const jacket = fixture("variant-group");
const JACKET_URL = "https://shop.example/variant-group";

describe("selecting from a published variant list", () => {
  it.each([
    [{ color: "Red", size: "S" }, "in_stock", "listed_in_stock"],
    [{ color: "Red", size: "M" }, "out_of_stock", "listed_out_of_stock"],
    [{ color: "Blue", size: "M" }, "not_offered", "combination_not_listed"],
    [{ color: "Green", size: "S" }, "not_offered", "value_not_listed"],
    [{ Colour: " red ", SIZE: "small" }, "in_stock", "listed_in_stock"],
    [{ sku: "LRJ-RED-M" }, "out_of_stock", "listed_out_of_stock"],
    [{ color: "Blue" }, "in_stock", "listed_in_stock"],
    [{ color: "Red" }, "unknown", "variants_disagree"],
    [{}, "unknown", "variants_disagree"],
    [{ color: "" }, "unknown", "variants_disagree"],
    [{ width: "Wide" }, "unknown", "option_not_described"],
    [{ constructor: "x" }, "unknown", "option_not_described"],
    [{ material: "recycled nylon", color: "Blue" }, "in_stock", "listed_in_stock"],
  ])("%j is %s (%s)", (selected, status, code) => {
    const { selection } = enrichHtml(jacket, JACKET_URL, selected as Record<string, string>);
    expect([selection.status, selection.reason.code]).toEqual([status, code]);
  });

  it("returns the matched variant, and names the listed values when there is none", () => {
    expect(enrichHtml(jacket, JACKET_URL, { color: "Red", size: "S" }).selection.variant?.sku).toBe("LRJ-RED-S");
    const missing = enrichHtml(jacket, JACKET_URL, { color: "Green" }).selection;
    expect(missing.variant).toBeNull();
    expect(missing.reason.message).toContain("Red, Blue");
  });

  it("uses the variant named by the page URL when nothing is selected", () => {
    const url = `${JACKET_URL}?utm_source=mail&sku=LRJ-RED-M`;
    expect(enrichHtml(jacket, url).selection).toMatchObject({
      status: "out_of_stock",
      variant: { sku: "LRJ-RED-M" },
    });
  });
});

describe("staying unknown when the page does not settle it", () => {
  it("does not treat a lone product as the full list of variants", () => {
    const { selection } = readJsonLd({ ...variant("Red", "S", "InStock"), name: "Shirt" }, { color: "Blue" });
    expect(selection).toMatchObject({ status: "unknown", reason: { code: "variant_list_not_published" } });
  });

  it("does not rule a value out while some variants lack that detail", () => {
    const data = group(variant("Red", "S", "InStock"), { "@type": "Product", url: "/p/2" });
    expect(readJsonLd(data, { color: "Blue" }).selection.reason.code).toBe("variant_data_incomplete");
  });

  it("does not take a multi-value color as either color", () => {
    const data = { "@type": "Product", name: "Shirt", color: ["Red", "Blue"], offers: { availability: "InStock" } };
    expect(readJsonLd(data, { color: "Red" }).selection.reason.code).toBe("option_not_described");
  });
});

describe("availability", () => {
  it.each([
    ["https://schema.org/LimitedAvailability", "in_stock"],
    ["http://schema.org/SoldOut", "out_of_stock"],
    ["Discontinued", "not_offered"],
    ["PreOrder", "unknown"],
    ["BackOrder", "unknown"],
    ["InStoreOnly", "unknown"],
    ["toString", "unknown"],
    [undefined, "unknown"],
  ])("%s is %s", (availability, status) => {
    expect(readJsonLd(group(variant("Red", "S", availability)), { color: "Red" }).selection.status).toBe(status);
  });

  it("combines several offers for one item", () => {
    const status = (...values: string[]) =>
      readJsonLd({ "@type": "Product", name: "Shirt", offers: values.map((availability) => ({ availability })) })
        .selection.status;
    expect(status("OutOfStock", "InStock")).toBe("in_stock");
    expect(status("OutOfStock", "SoldOut")).toBe("out_of_stock");
    expect(status("OutOfStock", "PreOrder")).toBe("unknown");
  });
});

describe("pages without one clear product", () => {
  it("reports missing data, broken data and several products differently", () => {
    const code = (html: string) => enrichHtml(html, "https://shop.example/x").selection.reason.code;
    expect(code(fixture("no-product"))).toBe("no_product_data");
    expect(code('<script type="application/ld+json">{oops</script>')).toBe("invalid_json_ld");
    expect(code(pageWith({ "@type": "Product", name: "A" }, { "@type": "Product", name: "B" }))).toBe(
      "multiple_products",
    );
  });
});
