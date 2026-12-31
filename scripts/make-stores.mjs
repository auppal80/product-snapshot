// Writes the 50 synthetic product pages in fixtures/stores, plus answers.json, their answer key.
// Everything is fictional. The output is the same on every run: node scripts/make-stores.mjs
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";

const OUT = new URL("../fixtures/stores/", import.meta.url);

// ---------------------------------------------------------------------------
// Pickers. These functions are copied into the pages, so they must stand alone.
// Each draws `values` into `host` and calls `pick(index)` when one is chosen.
// `c` is the page's class prefix, so pages do not share class names.
// ---------------------------------------------------------------------------

/** @typedef {{ name: string, c: string, values: Array<{ label: string, soldOut: boolean }>, selected: number, pick: (index: number) => void }} Picker */

const PICKERS = {
  /** @param {HTMLElement} host @param {Picker} p */
  dropdown(host, p) {
    host.innerHTML = `<label class="${p.c}-field">${p.name}
      <select name="${p.name.toLowerCase()}"><option value="">Choose a ${p.name.toLowerCase()}</option>${p.values
        .map((v, i) => `<option value="${i + 1}"${i === p.selected ? " selected" : ""}>${v.label}${v.soldOut ? " - Sold out" : ""}</option>`)
        .join("")}</select></label>`;
    const select = /** @type {HTMLSelectElement} */ (host.querySelector("select"));
    select.onchange = () => p.pick(select.selectedIndex - 1);
  },
  /** @param {HTMLElement} host @param {Picker} p */
  ariaRadios(host, p) {
    host.innerHTML = `<div role="radiogroup" aria-label="${p.name}" class="${p.c}-row">${p.values
      .map((v, i) => `<button type="button" role="radio" aria-checked="${i === p.selected}">${v.label}</button>`)
      .join("")}</div>`;
    host.querySelectorAll("button").forEach((el, i) => (el.onclick = () => p.pick(i)));
  },
  /** @param {HTMLElement} host @param {Picker} p */
  nativeRadios(host, p) {
    host.innerHTML = `<fieldset class="${p.c}-set"><legend>${p.name}</legend>${p.values
      .map((v, i) => `<label><input type="radio" name="${p.c}-${p.name}"${i === p.selected ? " checked" : ""}> ${v.label}</label>`)
      .join("")}</fieldset>`;
    host.querySelectorAll("input").forEach((el, i) => (el.onchange = () => p.pick(i)));
  },
  // Nothing but class names says that these are choices.
  /** @param {HTMLElement} host @param {Picker} p */
  plainSwatches(host, p) {
    const chosen = p.values[p.selected]?.label ?? "";
    host.innerHTML = `<p class="${p.c}-cap">${p.name}: <b>${chosen}</b></p><div class="${p.c}-row">${p.values
      .map((v, i) => `<div class="${p.c}-sw${i === p.selected ? ` ${p.c}-on` : ""}${v.soldOut ? ` ${p.c}-off` : ""}" title="${v.label}"></div>`)
      .join("")}</div>`;
    host.querySelectorAll("div[title]").forEach((el, i) => el.addEventListener("click", () => p.pick(i)));
  },
  /** @param {HTMLElement} host @param {Picker} p */
  links(host, p) {
    host.innerHTML = `<h4>${p.name}</h4><ul class="${p.c}-list">${p.values
      .map((v, i) => `<li${i === p.selected ? ' class="current"' : ""}><a href="#">${v.label}</a></li>`)
      .join("")}</ul>`;
    host.querySelectorAll("a").forEach((el, i) => {
      el.onclick = (event) => {
        event.preventDefault();
        p.pick(i);
      };
    });
  },
  // A dropdown built from a button and a list that is hidden until the button is clicked.
  /** @param {HTMLElement} host @param {Picker} p */
  menu(host, p) {
    const chosen = p.values[p.selected]?.label ?? `Select ${p.name.toLowerCase()}`;
    host.innerHTML = `<div class="${p.c}-menu"><span>${p.name}</span> <button type="button" aria-expanded="false">${chosen}</button><ul hidden>${p.values
      .map((v) => `<li>${v.label}${v.soldOut ? " (Sold out)" : ""}</li>`)
      .join("")}</ul></div>`;
    const button = /** @type {HTMLElement} */ (host.querySelector("button"));
    const list = /** @type {HTMLElement} */ (host.querySelector("ul"));
    button.onclick = () => {
      list.hidden = !list.hidden;
      button.setAttribute("aria-expanded", String(!list.hidden));
    };
    host.querySelectorAll("li").forEach((el, i) => (el.onclick = () => p.pick(i)));
  },
  /** @param {HTMLElement} host @param {Picker} p */
  thumbnails(host, p) {
    host.innerHTML = `<div class="${p.c}-cap">Choose ${p.name.toLowerCase()}</div><div class="${p.c}-row">${p.values
      .map((v, i) => {
        const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='40' height='40'><rect width='40' height='40' fill='hsl(${i * 70},45%,60%)'/></svg>`;
        return `<span class="${p.c}-th${i === p.selected ? " active" : ""}"><img width="40" height="40" alt="${v.label}" src="data:image/svg+xml,${encodeURIComponent(svg)}"></span>`;
      })
      .join("")}</div>`;
    host.querySelectorAll("span").forEach((el, i) => (el.onclick = () => p.pick(i)));
  },
  /** @param {HTMLElement} host @param {Picker} p */
  toggles(host, p) {
    host.innerHTML = `<strong id="${p.c}-${p.name}">${p.name}</strong><div role="group" aria-labelledby="${p.c}-${p.name}">${p.values
      .map((v, i) => `<button type="button" aria-pressed="${i === p.selected}">${v.label}${v.soldOut ? " Sold out" : ""}</button>`)
      .join("")}</div>`;
    host.querySelectorAll("button").forEach((el, i) => (el.onclick = () => p.pick(i)));
  },
};

/** How the check in test/stores.test.ts finds each picker's choices, inside its host element. */
const DRIVERS = {
  dropdown: { items: "select option:not([value=''])", label: "text" },
  ariaRadios: { items: "[role=radio]", label: "text" },
  nativeRadios: { items: "input", label: "parent" },
  plainSwatches: { items: "div[title]", label: "title" },
  links: { items: "a", label: "text" },
  menu: { items: "li", label: "text" },
  thumbnails: { items: "span", label: "alt" },
  toggles: { items: "button", label: "text" },
};

// ---------------------------------------------------------------------------
// The script that runs in every page. Also copied in, so it must stand alone.
// ---------------------------------------------------------------------------

/** @param {any} shop @param {Record<string, (host: HTMLElement, p: Picker) => void>} pickers */
function runPage(shop, pickers) {
  const find = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(`${shop.c}-${id}`));
  const [first, second] = shop.options;
  const firstValues = [...new Set(shop.variants.map((/** @type {any[]} */ v) => v[0]))];
  let a = shop.preselect ? 0 : -1;
  let b = shop.preselect ? 0 : -1;

  const choicesFor = (/** @type {number} */ index) =>
    shop.variants.filter((/** @type {any[]} */ v) => v[0] === firstValues[index]);

  function draw() {
    pickers[first.kind]?.(find("one"), {
      name: first.name,
      c: shop.c,
      selected: a,
      values: firstValues.map((label) => ({
        label,
        soldOut: shop.variants.every((/** @type {any[]} */ v) => v[0] !== label || !v[3]),
      })),
      pick(index) {
        a = index;
        b = shop.preselect ? 0 : -1; // The second list belongs to the first choice, so start it again.
        update();
      },
    });
    if (second) {
      pickers[second.kind]?.(find("two"), {
        name: second.name,
        c: shop.c,
        selected: b,
        values: choicesFor(a).map((/** @type {any[]} */ v) => ({ label: v[1], soldOut: !v[3] })),
        pick(index) {
          b = index;
          update();
        },
      });
      find("two").hidden = a < 0;
    }
    const chosen = second ? choicesFor(a)[b] : choicesFor(a)[0];
    const buy = find("buy");
    buy.disabled = !chosen || !chosen[3];
    buy.textContent = !chosen ? "Select options" : chosen[3] || shop.soldOutAs === "message" ? shop.buyText : "Sold out";
    find("price").textContent = shop.money.replace("#", (chosen ? chosen[2] : shop.from).toFixed(2));
    if (shop.soldOutAs === "message") {
      find("stock").textContent = !chosen ? "" : chosen[3] ? "In stock" : "Out of stock";
    }
  }
  const update = () => (shop.delay ? setTimeout(draw, shop.delay) : draw());
  draw();
}

// ---------------------------------------------------------------------------
// Page layouts
// ---------------------------------------------------------------------------

/** @typedef {{ c: string, name: string, description: string, was: string }} Parts */

const buyBox = {
  picker: (/** @type {Parts} */ p) => `<div id="${p.c}-one"></div><div id="${p.c}-two"></div>`,
  price: (/** @type {Parts} */ p) => `<p>${p.was}<span id="${p.c}-price"></span></p>`,
  buy: (/** @type {Parts} */ p) => `<p id="${p.c}-stock"></p><button type="button" id="${p.c}-buy"></button>`,
};

/** @type {Record<string, (p: Parts) => string>} */
const LAYOUTS = {
  plain: (p) => `<main><h1>${p.name}</h1><p>${p.description}</p>
${buyBox.price(p)}${buyBox.picker(p)}${buyBox.buy(p)}</main>`,

  // Buttons that are not options sit between the title and the buy button.
  busy: (p) => `<main><div class="${p.c}-gallery"><button type="button">Previous photo</button><button type="button">Next photo</button></div>
<h1>${p.name}</h1><a href="#reviews">4.6 (212 reviews)</a>${buyBox.price(p)}
${buyBox.picker(p)}
<a href="#size-guide">Size guide</a>
<div class="${p.c}-qty">Qty <button type="button">-</button><input value="1" aria-label="Quantity"><button type="button">+</button></div>
<button type="button">Add to wishlist</button>${buyBox.buy(p)}<p>${p.description}</p></main>`,

  // Other products on the page have prices and buy buttons of their own.
  related: (p) => `<main><section><h1>${p.name}</h1>${buyBox.price(p)}${buyBox.picker(p)}${buyBox.buy(p)}</section>
<section><h2>Goes well with</h2>
<article><h3>Plain Tote</h3><p>$12.00</p><button type="button">Add to cart</button></article>
<article><h3>Wool Laces</h3><p>$4.00</p><button type="button" disabled>Sold out</button></article></section>
<p>${p.description}</p></main>`,

  // The price is in a different column from the options.
  columns: (p) => `<table><tr><td><h1>${p.name}</h1>${buyBox.price(p)}<p>${p.description}</p></td>
<td>${buyBox.picker(p)}${buyBox.buy(p)}</td></tr></table>`,

  // A second product's buy button comes before the real one.
  offerFirst: (p) => `<aside><p>Today only: Travel Pouch</p><p>$9.00</p><button type="button">Add to cart</button></aside>
<main><h1>${p.name}</h1>${buyBox.picker(p)}${buyBox.price(p)}${buyBox.buy(p)}<p>${p.description}</p></main>`,

  // A dialog covers the page when it opens.
  popup: (p) => `<div class="${p.c}-overlay" role="dialog" aria-label="Newsletter"><p>Join our newsletter</p>
<button type="button" onclick="this.parentElement.remove()">No thanks</button></div>
<main><h1>${p.name}</h1><p>${p.description}</p>${buyBox.price(p)}${buyBox.picker(p)}${buyBox.buy(p)}</main>`,

  // No headings, sections or other landmarks.
  divs: (p) => `<div><div><div class="${p.c}-t">${p.name}</div><div><div>${buyBox.picker(p)}</div></div>
<div>${buyBox.price(p)}</div><div><div>${buyBox.buy(p)}</div></div></div><div>${p.description}</div></div>`,
};

// ---------------------------------------------------------------------------
// The 50 pages
// ---------------------------------------------------------------------------

/** @param {number} seed Small repeatable random number generator (a linear congruential one). */
function randomFrom(seed) {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

const WORDS = ["Alder", "Briar", "Copse", "Dapple", "Ember", "Fallow", "Gorse", "Heath", "Inlet", "Juniper"];
const ITEMS = [
  { noun: "Pullover", text: "Knitted pullover with ribbed cuffs.", sizes: ["XS", "S", "M", "L", "XL"], price: 48 },
  { noun: "Trail Shoe", text: "Lightweight shoe for dry paths.", sizes: ["6", "7", "8", "9", "10"], price: 92 },
  { noun: "Throw", text: "Woven throw with fringed ends.", sizes: ["Single", "Double", "King"], price: 65 },
  { noun: "Backpack", text: "Roll-top backpack with a padded back.", sizes: ["15 L", "20 L", "28 L"], price: 74 },
  { noun: "Belt", text: "Stitched belt with a plain buckle.", sizes: ["30", "32", "34", "36"], price: 26 },
];
const COLORS = ["Moss", "Clay", "Ink", "Oat", "Rust", "Slate", "Plum"];
const MONEY = ["$#", "£#", "€#", "USD #"];
const BUY_TEXT = ["Add to cart", "Add to bag", "Add to basket"];
const PREFIXES = ["pdp", "x7", "shop", "prod", "k", "item-view", "zq"];

const kinds = /** @type {Array<keyof typeof PICKERS>} */ (Object.keys(PICKERS));
const layouts = Object.keys(LAYOUTS);
const at = (/** @type {any[]} */ list, /** @type {number} */ i) => list[i % list.length];

/** Pages 1-36 have two options, 37-43 only a color, 44-50 only a size. */
function describePage(/** @type {number} */ n) {
  const random = randomFrom(n * 7919);
  const item = at(ITEMS, n);
  const colors = COLORS.map((color) => ({ color, key: random() })).sort((x, y) => x.key - y.key).map((x) => x.color);
  const colorValues = colors.slice(0, 3 + (n % 2));
  // Every third page with a dropdown first; the others take turns.
  const firstKind = n % 3 === 0 ? "dropdown" : at(kinds, n);
  const secondKind = at(kinds, n + 3 + Math.floor(n / 8));

  /** @type {Array<{ name: string, kind: keyof typeof PICKERS, values: string[] }>} */
  let options;
  if (n > 43) options = [{ name: "Size", kind: at(kinds, n), values: item.sizes }];
  else if (n > 36) options = [{ name: "Color", kind: at(kinds, n), values: colorValues }];
  else {
    const color = { name: "Color", values: colorValues };
    const size = { name: "Size", values: item.sizes };
    const [one, two] = n % 6 === 5 ? [size, color] : [color, size]; // Some pages ask for the size first.
    options = [{ ...one, kind: firstKind }, { ...two, kind: secondKind }];
  }

  const [first, second] = options;
  /** @type {Array<[string, string | null, number, boolean]>} */
  const variants = [];
  first?.values.forEach((one, i) => {
    const base = item.price + i * 4;
    if (!second) return variants.push([one, null, base, random() > 0.3]);
    // Drop a different value for each first choice, so that the second list always changes.
    const offered = second.values.filter((_, j) => j !== i % second.values.length);
    offered.forEach((two, j) => variants.push([one, two, base + (n % 4 === 0 ? j * 3 : 0), random() > 0.3]));
  });
  // Every page needs something in stock and something sold out.
  const last = variants.at(-1);
  if (last) last[3] = false;
  if (variants[0]) variants[0][3] = true;

  const layout = at(layouts, n + Math.floor(n / 7));
  return {
    id: `${String(n).padStart(2, "0")}-${options.map((o) => `${o.name}-${o.kind}`).join("-").toLowerCase()}`,
    c: at(PREFIXES, n),
    name: `${WORDS[Math.floor((n - 1) / 5)]} ${item.noun}`,
    description: item.text,
    layout,
    options,
    variants,
    preselect: n % 4 < 2,
    delay: n % 5 === 0 ? 250 : 0,
    soldOutAs: n % 2 ? "message" : "button",
    money: at(MONEY, n),
    buyText: at(BUY_TEXT, n),
    structuredData: at(["none", "json-ld", "meta"], n),
    reduced: n % 7 === 0,
  };
}

/** @param {ReturnType<typeof describePage>} page */
function renderPage(page) {
  const { c, name, description, options } = page;
  const from = Math.min(...page.variants.map((v) => v[2]));
  const currency = page.money.includes("£") ? "GBP" : page.money.includes("€") ? "EUR" : "USD";
  const shop = {
    c,
    options: options.map(({ name, kind }) => ({ name, kind })),
    variants: page.variants,
    from,
    preselect: page.preselect,
    delay: page.delay,
    soldOutAs: page.soldOutAs,
    money: page.money,
    buyText: page.buyText,
  };
  /** @type {Record<string, string>} */
  const head = {
    none: "",
    // Like many stores, these describe the product but not its variants.
    "json-ld": `<script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org",
      "@type": "Product",
      name,
      description,
      offers: { "@type": "AggregateOffer", lowPrice: from, priceCurrency: currency },
    })}</script>\n`,
    meta: `<meta property="og:type" content="product">
<meta property="og:title" content="${name}">
<meta property="og:description" content="${description}">\n`,
  };
  const was = page.reduced ? `<del>${page.money.replace("#", (from + 40).toFixed(2))}</del> ` : "";
  const used = [...new Set(options.map((o) => o.kind))];
  const body = LAYOUTS[page.layout]?.({ c, name, description, was }) ?? "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${name}</title>
${head[page.structuredData]}<style>
body { font: 16px sans-serif; margin: 2rem; }
.${c}-row { display: flex; gap: 6px; }
.${c}-sw { width: 32px; height: 32px; border: 1px solid #888; cursor: pointer; }
.${c}-on, .active, .current { outline: 2px solid #000; }
.${c}-off { opacity: 0.4; }
.${c}-overlay { position: fixed; inset: 0; background: #fffc; padding: 4rem; }
</style>
</head>
<body>
${options.length === 2 ? body : body.replace(`<div id="${c}-two"></div>`, "")}
<script>
const pickers = {
${used.map((kind) => PICKERS[kind].toString()).join(",\n")}
};
${runPage.toString()}
runPage(${JSON.stringify(shop)}, pickers);
</script>
</body>
</html>
`;
}

mkdirSync(OUT, { recursive: true });
for (const file of readdirSync(OUT)) {
  if (/^\d\d-.*\.html$/.test(file)) rmSync(new URL(file, OUT)); // Only files this script made.
}
const pages = Array.from({ length: 50 }, (_, i) => describePage(i + 1));
for (const page of pages) writeFileSync(new URL(`${page.id}.html`, OUT), renderPage(page));

const answers = pages.map((page) => ({
  id: page.id,
  name: page.name,
  description: page.description,
  layout: page.layout,
  options: page.options,
  variants: page.variants.map(([one, two, price, available]) => ({
    selected: Object.fromEntries(page.options.map((o, i) => [o.name.toLowerCase(), i === 0 ? one : two])),
    price,
    status: available ? "in_stock" : "out_of_stock",
  })),
  // For checking the page itself. A reader must not use this.
  drive: {
    pickers: page.options.map((o, i) => ({ host: `#${page.c}-${i ? "two" : "one"}`, ...DRIVERS[o.kind] })),
    price: `#${page.c}-price`,
    buy: `#${page.c}-buy`,
  },
}));
writeFileSync(new URL("answers.json", OUT), JSON.stringify(answers, null, 1) + "\n");
console.log(`Wrote ${pages.length} pages with ${answers.reduce((sum, a) => sum + a.variants.length, 0)} variants.`);
