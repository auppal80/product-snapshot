# product-snapshot

A REST API and TypeScript library that turn a product page into structured JSON: title, description, prices, images, options and variants. Ask about a specific variant and it answers `in_stock`, `out_of_stock`, `not_offered` or `unknown`, always with a reason.

It reads what the page itself publishes, using fixed rules. There is no AI in the application, and it does not guess: if the page does not settle a question, the answer is `unknown`.

This is an early prototype, developed against fictional storefront pages in [`fixtures/`](fixtures).

## Try it

Needs Node.js 22.12 or later.

```sh
npm install
npx playwright install chromium   # for "interact", "render" and their tests
npm run demo
```

This starts a fictional storefront on port 4100 and the API on port 3000. In another terminal:

```sh
curl -s http://127.0.0.1:3000/v1/snapshots \
  -H 'content-type: application/json' \
  -d '{"url":"http://127.0.0.1:4100/variant-group","selected":{"color":"Red","size":"M"}}'
```

The response, with `product` shortened:

```json
{
  "data": {
    "url": "http://127.0.0.1:4100/variant-group",
    "product": {
      "name": "Larkmoor Rain Jacket",
      "priceRange": { "low": 89, "high": 95.5, "currency": "USD" },
      "options": { "color": ["Red", "Blue"], "size": ["S", "M"], "material": ["Recycled nylon"] },
      "variants": ["..."]
    },
    "source": "json-ld",
    "selection": {
      "status": "out_of_stock",
      "reason": { "code": "listed_out_of_stock", "message": "The page lists availability OutOfStock." },
      "variant": { "sku": "LRJ-RED-M", "...": "..." }
    },
    "warnings": []
  },
  "meta": { "cached": false, "fetchedAt": "2026-01-01T00:00:00.000Z" }
}
```

## Working offline

Only installing the packages needs a network, or an npm mirror. The demo and the tests use made-up pages served from localhost, so they run with no internet access.

Playwright normally downloads its own browser. To use an installed Chrome instead, skip that download and set `SNAPSHOT_BROWSER`:

```sh
npm ci
export SNAPSHOT_BROWSER=chrome   # or a full path, such as /usr/bin/chromium
npm test
npm run demo
```

In PowerShell, write `$env:SNAPSHOT_BROWSER = "chrome"`.

If npm uses a mirror, it must have the versions in `package-lock.json`.

## API

### `POST /v1/snapshots`

| Field | Type | Meaning |
|---|---|---|
| `url` | string, required | Absolute http(s) URL of the product page |
| `selected` | object | Chosen options, such as `{"color": "Red", "size": "M"}`. `sku` works too |
| `interact` | boolean | Open the page in headless Chromium, choose the `selected` options on it, and report the price and availability it then shows |
| `render` | boolean | Run the page's JavaScript in headless Chromium first. Slower; for pages that add their product data with scripts |

Success is `{ "data", "meta" }`. Every failure is `{ "error": { "code", "message" } }`:

| HTTP | Code | When |
|---|---|---|
| 400 | `invalid_request` | The input is wrong |
| 403 | `url_not_allowed` | The host, or a redirect target, is not in `ALLOWED_HOSTS` |
| 422 | `not_html` | The URL is not an HTML page |
| 502 | `http_error`, `fetch_failed` | The page could not be loaded |
| 503 | `busy` | Too many loads are waiting |

A page that loads but has no usable product data is a 200 with `product: null` and the reason in `selection`.

#### Choosing options on the page

By default the answer comes from the product data the page publishes. With `"interact": true` it comes from the page itself:

```sh
curl -s http://127.0.0.1:3000/v1/snapshots \
  -H 'content-type: application/json' \
  -d '{"url":"http://127.0.0.1:4100/swatch-store","selected":{"color":"Blue","size":"M"},"interact":true}'
```

- It understands dropdowns, radio buttons, and button groups with ARIA roles. Swatches marked only by CSS classes are not recognized yet.
- It clicks option pickers only, never "Add to cart" or anything else.
- After each choice it waits for the page's data requests, then checks that every option is still selected.
- The result is `unknown` if a picker is missing or disabled without explanation, if the page asks for another option, or if its signs conflict.
- `selection.variant` holds the options chosen and the price shown. `product` still holds what the page publishes. If the two disagree about stock, `warnings` says so.
- Button and stock wording is recognized in English only.

`GET /health` returns `{ "data": { "status": "ok" } }`.

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `ALLOWED_HOSTS` | empty: refuse everything | Comma-separated hosts the API may load, with the port if it is not the default |
| `HOST`, `PORT` | `127.0.0.1`, `3000` | Where to listen |
| `CACHE_TTL_SECONDS` | `300` | How long a page's data is reused; `0` turns caching off |
| `MAX_CONCURRENT_LOADS` | `4` | Pages loaded at the same time; up to 50 more wait |
| `SNAPSHOT_BROWSER` | the one Playwright downloads | Installed browser to use: `chrome`, or a full path to Chrome or Chromium |

To run without the demo: `npm run build`, then `npm start`.

**Only allow sites whose terms permit automated access.** The project does not read `robots.txt` for you and does nothing to get around blocks. The API has no authentication, so keep it on localhost or put it behind something that does.

## What the statuses mean

| Status | Returned when |
|---|---|
| `in_stock` | The matching variant is listed as `InStock`, `LimitedAvailability` or `OnlineOnly` |
| `out_of_stock` | It is listed as `OutOfStock` or `SoldOut` |
| `not_offered` | With `interact`, the option is missing from the page's picker. Otherwise, the page publishes a variant list (`hasVariant`) and the selection is not in it, or the variant is `Discontinued` |
| `unknown` | Anything else, including `PreOrder`, `BackOrder` and `InStoreOnly` |

- If a selection matches several variants, it gets a status only when they all agree.
- With nothing selected, a variant whose URL equals the page's URL is used.
- Values are compared exactly, apart from case, spacing and letter sizes (`Medium` = `M`). "Navy" does not match "Navy Blue": that gives `not_offered`, and the message names the values the page does list.
- Every `reason.code` is listed in [`src/types.ts`](src/types.ts).

## Architecture

```
POST /v1/snapshots
  api/app.ts          validation, response shape, HTTP status codes
  api/service.ts      cache and concurrency limit around loading and reading a page
    fetch-page.ts       plain HTTP: timeout, retries, redirect checks, size limit
    browser-loader.ts   Playwright: same download rules, then runs the page's scripts
    live-selection.ts   chooses options in the browser and judges what the page shows
    page-options.ts     finds pickers, prices and stock signs on the page
  enrich.ts           HTML -> product -> snapshot
    jsonld.ts           finds and parses JSON-LD, follows @id references
    product.ts          picks the page's product and reads its variants
    meta-tags.ts        fallback when there is no JSON-LD product
    selection.ts        decides the status and the reason
```

- **The page's data is cached, not the answer**, so different selections on one page share a single load. `interact` is the exception: each selection is cached separately. Simultaneous requests for a page also share it. Failures are not cached. The cache is in memory, per process.
- **Retries are bounded**: two more attempts after a network error or HTTP 429, 502, 503 or 504, honoring `Retry-After`, all within one 15-second limit.
- **The host allowlist applies to every redirect**, and to everything the browser requests. A script served from another host, such as a CDN, runs only if that host is allowed too.

## Use as a library

After `npm run build`, `dist/index.js` exports the same logic without the server:

```ts
import { enrich, enrichHtml } from "./dist/index.js";

const snapshot = await enrich("https://shop.example/jacket", { color: "Red", size: "M" });
const offline = enrichHtml(html, "https://shop.example/jacket", { color: "Red" });
```

`enrich` accepts any http(s) URL unless you pass `allowUrl`. Pass one if URLs come from other people.

## Test stores

[`fixtures/stores`](fixtures/stores) holds 50 fictional product pages, written by [`scripts/make-stores.mjs`](scripts/make-stores.mjs):

- 36 have two options, and choosing the first changes the choices in the second. In 15 of them the first is a dropdown.
- 14 have one option: 7 a color, 7 a size.
- They combine 8 kinds of picker with 7 page layouts. Some pages update slowly, open with a pop-up, or show other products with their own buy buttons.

`answers.json` lists the price and stock status of every variant, and `test/stores.test.ts` checks each page against it. The `interact` mode does not yet recognize every kind of picker used in them.

`npm run demo` serves them too, for example at `http://127.0.0.1:4100/stores/37-color-menu`.

## Development

```sh
npm test            # unit and integration tests; no internet access needed
npm run typecheck
```

Next steps:

- Read microdata for pages without JSON-LD
- Recognize swatches that have no ARIA roles
- Respect `robots.txt`
- Run the tests in CI
- Publish an OpenAPI description

## License

[MIT](LICENSE). Dependencies keep their own licenses: Fastify and htmlparser2 (MIT), entities (BSD-2-Clause), Playwright (Apache-2.0).
