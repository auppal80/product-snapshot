import { describe, expect, it } from "vitest";
import { enrichHtml } from "../src/index.js";
import { PAGE_URL, fixture, group, pageWith, readJsonLd, variant } from "./helpers.js";

describe("storefront layouts", () => {
  it("reads a ProductGroup with variants", () => {
    const { product, source } = enrichHtml(fixture("variant-group"), "https://shop.example/variant-group");
    expect(source).toBe("json-ld");
    expect(product).toMatchObject({
      name: "Larkmoor Rain Jacket",
      description: "A light shell for wet & windy days.",
      brand: "Fennel & Stone",
      images: ["https://shop.example/images/jacket.jpg"],
      priceRange: { low: 89, high: 95.5, currency: "USD" },
      options: { color: ["Red", "Blue"], size: ["S", "M"], material: ["Recycled nylon"] },
    });
    expect(product?.variants).toHaveLength(3);
  });

  it("reads one product from @graph, following references and ignoring related items", () => {
    const { product, selection } = enrichHtml(fixture("single-product"), PAGE_URL);
    expect(product).toMatchObject({ name: "Tidepool Mug", gtin: "0000000000017", options: { color: ["Sea green"] } });
    expect(product?.variants[0]?.offers[0]?.seller).toBe("Example Kitchenware");
    expect(selection.status).toBe("in_stock");
  });

  it("treats offers with their own SKUs as variants", () => {
    const { product, selection } = enrichHtml(fixture("offers-by-sku"), PAGE_URL, { sku: "TOTE-L" });
    expect(product?.priceRange).toEqual({ low: 20, high: 28, currency: "GBP" });
    expect(selection).toMatchObject({ status: "out_of_stock", variant: { name: "Large" } });
  });

  it("falls back to meta tags, which never prove that something is not offered", () => {
    const { product, source, selection } = enrichHtml(fixture("meta-only"), PAGE_URL);
    expect(source).toBe("meta-tags");
    expect(product).toMatchObject({
      name: "Quill Desk Lamp",
      images: ["https://shop.example/images/lamp.jpg"],
      priceRange: { low: 1049, high: 1049, currency: "USD" },
    });
    expect(selection.status).toBe("in_stock");
    expect(enrichHtml(fixture("meta-only"), PAGE_URL, { color: "Black" }).selection.status).toBe("unknown");
  });
});

describe("JSON-LD variations", () => {
  it("joins variants that point to their group", () => {
    const parent = { "@type": "ProductGroup", "@id": "#g", name: "Shirt", variesBy: "color" };
    const red = { ...variant("Red", "S", "InStock"), name: "Shirt red", isVariantOf: { "@id": "#g" } };
    const blue = { ...variant("Blue", "S", "OutOfStock"), name: "Shirt blue", isVariantOf: { "@id": "#g" } };
    const result = readJsonLd({ "@graph": [red, blue, parent] }, { color: "Blue" });
    expect(result.product?.name).toBe("Shirt");
    expect(result.selection.status).toBe("out_of_stock");
    expect(readJsonLd({ "@graph": [red, blue, parent] }, { color: "Green" }).selection.status).toBe("unknown");
  });

  it("follows hasVariant references to products elsewhere on the page", () => {
    const red = { ...variant("Red", "S", "InStock"), "@id": "#red" };
    const { product, selection } = readJsonLd({ "@graph": [red, group({ "@id": "#red" })] }, { color: "Red" });
    expect(product?.variants).toHaveLength(1);
    expect(selection.status).toBe("in_stock");
  });

  it("picks the product whose URL is the page's", () => {
    const html = pageWith([
      { "@type": "Product", name: "Other", url: "/p/2" },
      { "@type": "Product", name: "This one", url: "http://www.shop.example/p/1/" },
    ]);
    expect(enrichHtml(html, PAGE_URL).product?.name).toBe("This one");
  });

  it("reads additionalProperty and SizeSpecification as options", () => {
    const item = {
      "@type": "Product",
      size: { "@type": "SizeSpecification", name: "M" },
      additionalProperty: { "@type": "PropertyValue", name: "Sleeve Length", value: "Long" },
      offers: { availability: "InStock" },
    };
    expect(readJsonLd(group(item), { size: "Medium", "sleeve length": "long" }).selection.status).toBe("in_stock");
  });

  it("skips list prices and prices it cannot read safely", () => {
    const price = (offers: object) =>
      readJsonLd({ "@type": "Product", name: "A", offers }).product?.variants[0]?.offers[0]?.price;
    const specs = [{ price: 50, priceType: "https://schema.org/ListPrice" }, { price: 40 }];
    expect(price({ priceSpecification: specs })).toBe(40);
    expect(price({ price: "19,99" })).toBeNull();
  });

  it("keeps going past a broken block, and tolerates wrappers and raw line breaks", () => {
    const html = `<script type="application/ld+json">{bad</script>
      <script type="Application/LD+JSON; charset=utf-8"><!-- {"@type":"Product","name":"Two
      lines"}; --></script>`;
    const { product, warnings } = enrichHtml(html, PAGE_URL);
    expect(product?.name).toBe("Two lines");
    expect(warnings).toHaveLength(1);
  });

  it("survives circular references", () => {
    const data = { "@graph": [{ "@type": "ProductGroup", "@id": "#g", name: "A", hasVariant: { "@id": "#v" }, mainEntity: { "@id": "#g" } },
      { ...variant("Red", "S", "InStock"), "@id": "#v", isVariantOf: { "@id": "#g" } }] };
    expect(readJsonLd(data).selection.status).toBe("in_stock");
  });
});
