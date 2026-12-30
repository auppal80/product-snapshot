import { describe, expect, it, vi } from "vitest";
import { enrich } from "../src/index.js";
import { fetchPage } from "../src/fetch-page.js";
import { PAGE_URL, fixture } from "./helpers.js";

const ok = () => new Response("<p>hi</p>", { headers: { "content-type": "text/html" } });
const status = (code: number, headers = {}) => new Response(null, { status: code, headers });
const fast = { retryDelayMs: 1 };

function replies(...steps: Array<() => Response>) {
  let i = 0;
  return vi.fn<typeof fetch>(async () => steps[Math.min(i++, steps.length - 1)]!());
}

describe("fetchPage", () => {
  it("retries temporary failures", async () => {
    const fetch = replies(() => status(503), () => { throw new TypeError("connection reset"); }, ok);
    expect(await fetchPage(PAGE_URL, { ...fast, fetch })).toMatchObject({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("stops after the retry limit, and does not retry a 404", async () => {
    const down = replies(() => status(503));
    expect(await fetchPage(PAGE_URL, { ...fast, fetch: down })).toMatchObject({ reason: { code: "http_error" } });
    expect(down).toHaveBeenCalledTimes(3);
    const gone = replies(() => status(404));
    await fetchPage(PAGE_URL, { ...fast, fetch: gone });
    expect(gone).toHaveBeenCalledTimes(1);
  });

  it("checks redirect targets before requesting them", async () => {
    const fetch = replies(() => status(302, { location: "http://10.0.0.1/admin" }));
    const allowUrl = (url: URL) => url.host === "shop.example";
    expect(await fetchPage(PAGE_URL, { fetch, allowUrl })).toMatchObject({ reason: { code: "url_not_allowed" } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("limits redirects, size and content type", async () => {
    const code = async (response: () => Response, options = {}) => {
      const result = await fetchPage(PAGE_URL, { ...fast, ...options, fetch: replies(response) });
      return result.ok ? "ok" : result.reason.code;
    };
    expect(await code(() => status(302, { location: "/loop" }))).toBe("fetch_failed");
    expect(await code(ok, { maxBytes: 3 })).toBe("fetch_failed");
    expect(await code(() => new Response("%PDF", { headers: { "content-type": "application/pdf" } }))).toBe("not_html");
  });

  it("times out, even while waiting to retry", async () => {
    const fetch = replies(() => status(503, { "retry-after": "60" }));
    const result = await fetchPage(PAGE_URL, { fetch, timeoutMs: 30 });
    expect(result).toMatchObject({ reason: { message: expect.stringContaining("timeout") } });
  });

  it("decodes the declared charset", async () => {
    const body = new Uint8Array([0x63, 0x61, 0x66, 0xe9]);
    const fetch = replies(() => new Response(body, { headers: { "content-type": "text/html; charset=iso-8859-1" } }));
    expect(await fetchPage(PAGE_URL, { fetch })).toMatchObject({ html: "café" });
  });
});

describe("enrich", () => {
  it("loads a page and answers for the selection", async () => {
    const fetch = replies(() => new Response(fixture("variant-group"), { headers: { "content-type": "text/html" } }));
    const { selection } = await enrich(PAGE_URL, { color: "Red", size: "M" }, { fetch });
    expect(selection.status).toBe("out_of_stock");
  });

  it("reports load failures as unknown, and throws for a bad URL or an abort", async () => {
    const fetch = replies(() => status(404));
    expect(await enrich(PAGE_URL, {}, { fetch })).toMatchObject({ product: null, selection: { status: "unknown" } });
    await expect(enrich("file:///etc/hosts")).rejects.toThrow(TypeError);
    await expect(enrich(PAGE_URL, {}, { fetch, signal: AbortSignal.abort() })).rejects.toThrow();
  });
});
