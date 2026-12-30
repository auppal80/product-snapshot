import type { Page, Request } from "playwright";
import { comparableValue, optionKey } from "./normalize.js";
import { chooseItem, readOutcome, scanOptions, type OptionGroup, type OptionItem } from "./page-options.js";
import { parsePrice } from "./product.js";
import type { ReasonCode, Selected, VariantStatus } from "./types.js";

export interface LiveResult {
  status: VariantStatus;
  code: ReasonCode;
  message: string;
  /** The options that were chosen, as the page names them. Null unless all were chosen. */
  chosen: Record<string, string> | null;
  price: number | null;
  currency: string | null;
}

interface Wanted {
  name: string;
  key: string;
  value: string;
}

const QUIET_MS = 400;
const SETTLE_TIMEOUT_MS = 6_000;

/** Chooses the options on an open product page, then reads the price and availability it shows. */
export async function selectOnPage(page: Page, selected: Selected): Promise<LiveResult> {
  const wanted: Wanted[] = Object.entries(selected).map(([name, value]) => ({
    name,
    key: optionKey(name),
    value: String(value).trim(),
  }));
  const network = watchNetwork(page);
  if (!(await network.settle())) return unknown("page_not_settled", "The page kept loading data.");
  network.forgetFailures();

  // Choosing one option can add, enable or disable others, so the page is read again after each.
  const pending = [...wanted];
  while (pending.length > 0) {
    const groups = await scanOptions(page);
    const found = pending.map((want) => locate(groups, want));
    const ready = found.findIndex((f) => f.kind === "item" && (f.item.selected || !f.item.disabled));
    if (ready === -1) {
      // A sold-out or missing value says more than a picker that could not be found.
      const blocker = found.find((f) => f.kind === "missing" || f.kind === "item") ?? found[0]!;
      return explainBlocked(blocker, wanted.length > 1);
    }
    const target = found[ready]!;
    pending.splice(ready, 1);
    if (target.kind !== "item" || target.item.selected) continue;
    await chooseItem(page, target.group, target.item);
    if (!(await network.settle())) {
      return unknown("page_not_settled", "The page did not finish updating after an option was chosen.");
    }
  }
  if (network.failed()) {
    return unknown("page_not_settled", "A data request failed after an option was chosen, so the page may be out of date.");
  }

  // Confirm on a fresh read: a later choice may have undone an earlier one.
  const groups = await scanOptions(page);
  const confirmed: Array<{ want: Wanted; group: OptionGroup; item: OptionItem }> = [];
  for (const want of wanted) {
    const result = locate(groups, want);
    if (result.kind !== "item" || !result.item.selected) {
      return unknown("selection_not_confirmed", `The page does not show ${want.name} "${want.value}" as selected.`);
    }
    confirmed.push({ want, group: result.group, item: result.item });
  }

  const outcome = await readOutcome(page, confirmed.map(({ group }) => group.index));
  const others = groups.filter(
    (group) =>
      outcome.groupsInBuyBox.includes(group.index) &&
      !confirmed.some((c) => c.group === group) &&
      group.items.length !== 1 &&
      !group.names.some((name) => /^(quantity|qty)$/.test(groupKey(name))),
  );
  if (others.length > 0) {
    const names = others.map((group) => group.names[0] ?? "an unnamed option").join(", ");
    return unknown("more_options_needed", `The page also asks for: ${names}.`);
  }

  const { price, currency } = readPrice(outcome.prices);
  const result = {
    chosen: Object.fromEntries(confirmed.map(({ want, item }) => [want.key, item.label])),
    price,
    currency,
  };
  const soldOut = outcome.saysOutOfStock || confirmed.some(({ item }) => item.soldOut);
  const available = outcome.canBuy || outcome.saysInStock;
  if (soldOut && !available) {
    return { ...result, status: "out_of_stock", code: "shown_out_of_stock", message: "With these options chosen, the page says it is sold out." };
  }
  if (available && !soldOut) {
    const sign = outcome.canBuy ? "the page offers it for sale" : 'the page says "In stock"';
    return { ...result, status: "in_stock", code: "shown_in_stock", message: `With these options chosen, ${sign}.` };
  }
  const message = soldOut
    ? "With these options chosen, the page shows both sold-out and available signs."
    : "With these options chosen, the page does not clearly show whether it is available.";
  return { ...result, status: "unknown", code: "availability_inconclusive", message };
}

type Located =
  | { kind: "item"; want: Wanted; group: OptionGroup; item: OptionItem }
  | { kind: "missing"; want: Wanted; group: OptionGroup }
  | { kind: "no_picker"; want: Wanted }
  | { kind: "several_pickers"; want: Wanted };

function locate(groups: OptionGroup[], want: Wanted): Located {
  const matching = groups.filter((group) => group.names.some((name) => groupKey(name) === want.key));
  if (matching.length > 1) return { kind: "several_pickers", want };
  const group = matching[0];
  if (!group) return { kind: "no_picker", want };
  const value = comparableValue(want.key, want.value);
  const item = group.items.find(({ label }) => comparableValue(want.key, label) === value);
  return item ? { kind: "item", want, group, item } : { kind: "missing", want, group };
}

function explainBlocked(blocker: Located, combined: boolean): LiveResult {
  const { name, value } = blocker.want;
  const label = `${name} "${value}"`;
  switch (blocker.kind) {
    case "no_picker":
      return unknown("option_control_not_found", `No picker for "${name}" was found on the page.`);
    case "several_pickers":
      return unknown("option_control_not_found", `The page has more than one picker for "${name}".`);
    case "item":
      return blocker.item.soldOut
        ? { ...unknown("shown_out_of_stock", `The page marks ${label} as sold out.`), status: "out_of_stock" }
        : unknown("option_disabled", `The page does not let ${label} be chosen, and does not say why.`);
    case "missing": {
      const listed = blocker.group.items.map((item) => item.label);
      if (listed.length === 0) return unknown("option_control_not_found", `The picker for "${name}" is empty.`);
      return {
        ...unknown(
          combined ? "combination_not_listed" : "value_not_listed",
          `${label} is not among the choices the page shows: ${listed.join(", ")}.`,
        ),
        status: "not_offered",
      };
    }
  }
}

/** "Color: Red", "Choose a colour", "options[Color]" and "attribute_pa_color" all give "color". */
function groupKey(name: string): string {
  const bracketed = /\[([^\]]+)\]$/.exec(name)?.[1] ?? name;
  return optionKey(
    bracketed
      .replace(/:.*$/, "")
      .replace(/^attribute_(pa_)?/i, "")
      .replace(/^(please )?(select|choose|pick)( an?| your| the)? /i, "")
      .replace(/\s*\*$/, ""),
  );
}

const CURRENCY_BY_SYMBOL: Record<string, string> = { "€": "EUR", "£": "GBP", "₹": "INR" };

/** Several different prices are ambiguous, so they give null. "$" alone does not name a currency. */
function readPrice(prices: string[]): { price: number | null; currency: string | null } {
  if (prices.length !== 1) return { price: null, currency: null };
  const shown = prices[0]!;
  const symbol = /[€£₹]/.exec(shown)?.[0];
  return {
    price: parsePrice(shown.replace(/[^\d.,]/g, "")),
    currency: /[A-Z]{3}/.exec(shown)?.[0] ?? (symbol ? CURRENCY_BY_SYMBOL[symbol]! : null),
  };
}

function unknown(code: ReasonCode, message: string): LiveResult {
  return { status: "unknown", code, message, chosen: null, price: null, currency: null };
}

/** Tracks the page's data requests, so that stale prices are not read while one is running. */
function watchNetwork(page: Page): { settle(): Promise<boolean>; failed(): boolean; forgetFailures(): void } {
  const running = new Set<Request>();
  let lastChange = Date.now();
  let failed = false;
  const isData = (request: Request) => ["fetch", "xhr"].includes(request.resourceType());
  const finish = (request: Request) => {
    if (running.delete(request)) lastChange = Date.now();
  };
  page.on("request", (request) => {
    if (!isData(request)) return;
    running.add(request);
    lastChange = Date.now();
  });
  page.on("requestfinished", finish);
  page.on("requestfailed", (request) => {
    // Requests refused by the host allowlist are reported separately, as a warning.
    if (running.has(request) && request.failure()?.errorText !== "net::ERR_BLOCKED_BY_CLIENT") failed = true;
    finish(request);
  });
  page.on("response", (response) => {
    if (isData(response.request()) && response.status() >= 400) failed = true;
  });

  return {
    failed: () => failed,
    forgetFailures: () => {
      failed = false;
    },
    async settle() {
      const start = Date.now();
      lastChange = start;
      while (Date.now() - start < SETTLE_TIMEOUT_MS) {
        if (running.size === 0 && Date.now() - lastChange >= QUIET_MS) return true;
        await page.waitForTimeout(50);
      }
      return false;
    },
  };
}
