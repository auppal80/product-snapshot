import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

export const PAGES = [
  "variant-group",
  "single-product",
  "offers-by-sku",
  "meta-only",
  "client-rendered",
  "swatch-store",
  "dropdown-store",
  "no-product",
];

/**
 * Serves the synthetic storefront pages on localhost.
 * @param {number} [port] 0 picks a free port.
 */
export async function startDemoStore(port = 0) {
  /** @type {string[]} */
  const requests = [];
  const server = createServer(async (request, response) => {
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    requests.push(path);
    if (path === "/moved") return void response.writeHead(302, { location: "/single-product" }).end();
    if (path === "/leaves-site") return void response.writeHead(302, { location: "http://elsewhere.example/" }).end();
    if (path === "/stock.json") {
      const query = new URL(request.url ?? "/", "http://localhost").searchParams;
      const available = !(query.get("color") === "Red" && query.get("size") === "M");
      const price = query.get("color") === "Blue" ? "$55.00" : "$50.00";
      await new Promise((resolve) => setTimeout(resolve, 600)); // slow on purpose
      return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ available, price }));
    }
    if (!PAGES.includes(path.slice(1))) return void response.writeHead(404).end();
    const html = await readFile(new URL(`../fixtures${path}.html`, import.meta.url));
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(undefined)));
  const address = server.address();
  const host = `127.0.0.1:${typeof address === "object" && address ? address.port : port}`;
  return {
    host,
    origin: `http://${host}`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve(undefined))),
  };
}
