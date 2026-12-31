import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readConfig } from "../src/api/config.js";
import { startApi } from "../src/api/start.js";
import { startDemoStore } from "../scripts/demo-store.mjs";

let store: Awaited<ReturnType<typeof startDemoStore>>;
let api: FastifyInstance;

beforeAll(async () => {
  store = await startDemoStore();
  api = await startApi(readConfig({ ...process.env, PORT: "0", ALLOWED_HOSTS: store.host }), { logger: false });
});
afterAll(async () => {
  await api.close();
  await store.close();
});

async function post(payload: object | string) {
  const response = await api.inject({
    method: "POST",
    url: "/v1/snapshots",
    headers: { "content-type": "application/json" },
    payload,
  });
  return { status: response.statusCode, body: response.json() };
}

describe("POST /v1/snapshots", () => {
  it("answers over HTTP, loading a page once for several simultaneous selections", async () => {
    const url = `${store.origin}/variant-group`;
    const bodies = await Promise.all([post({ url, selected: { color: "Red", size: "S" } }), post({ url, selected: { color: "Green" } })]);
    expect(bodies.map(({ body }) => body.data.selection.status)).toEqual(["in_stock", "not_offered"]);
    expect((await post({ url })).body.meta.cached).toBe(true);
    expect(store.requests.filter((path) => path === "/variant-group")).toHaveLength(1);
  });

  it("chooses options on the page, and caches each selection separately", async () => {
    const ask = (color: string) =>
      post({ url: `${store.origin}/swatch-store`, selected: { color, size: "M" }, interact: true });
    const [blue, red] = await Promise.all([ask("Blue"), ask("Red")]);
    expect([blue.body.data.selection.status, red.body.data.selection.status]).toEqual(["in_stock", "out_of_stock"]);
    expect((await ask("Blue")).body.meta.cached).toBe(true);
  }, 30_000);

  it("follows redirects on the allowed host and answers 200 when a page has no product", async () => {
    const moved = await post({ url: `${store.origin}/moved` });
    expect(moved.body.data).toMatchObject({ url: `${store.origin}/single-product`, product: { name: "Tidepool Mug" } });
    const empty = await post({ url: `${store.origin}/no-product` });
    expect([empty.status, empty.body.data.selection.reason.code]).toEqual([200, "no_product_data"]);
  });

  it.each([
    ["http://elsewhere.example/", 403, "url_not_allowed"],
    ["/leaves-site", 403, "url_not_allowed"],
    ["/missing", 502, "http_error"],
  ])("refuses or fails %s with %i", async (url, status, code) => {
    const result = await post({ url: url.startsWith("/") ? store.origin + url : url });
    expect(result).toEqual({ status, body: { error: { code, message: expect.any(String) } } });
  });

  it.each([
    [{}],
    [{ url: "not a url" }],
    [{ url: "file:///etc/hosts" }],
    [{ url: 5 }],
    [{ url: "http://a.example", extra: 1 }],
    [{ url: "http://a.example", selected: { color: ["Red"] } }],
    [{ url: "http://a.example", interact: true }],
    ["{broken"],
  ])("rejects %j as invalid", async (payload) => {
    const { status, body } = await post(payload);
    expect([status, body.error.code]).toEqual([400, "invalid_request"]);
  });
});

it("uses the same error shape for unknown routes", async () => {
  const response = await api.inject("/nope");
  expect([response.statusCode, response.json().error.code]).toEqual([404, "not_found"]);
  expect((await api.inject("/health")).json()).toEqual({ data: { status: "ok" } });
});

it("rejects bad configuration", () => {
  expect(() => readConfig({ PORT: "abc" })).toThrow("PORT");
  expect(readConfig({}).allowedHosts.size).toBe(0);
  expect(readConfig({}).browser).toBeUndefined();
});
