import type { Page } from "playwright";

/** An option picker found on the page: a dropdown, radio buttons, or a group of buttons. */
export interface OptionGroup {
  index: number;
  kind: "select" | "buttons";
  /** Everything that might name the option, most reliable first. */
  names: string[];
  items: OptionItem[];
}

export interface OptionItem {
  index: number;
  label: string;
  disabled: boolean;
  soldOut: boolean;
  selected: boolean;
}

export interface VisibleOutcome {
  /** Groups sharing the buy box, including ones that were not asked for. */
  groupsInBuyBox: number[];
  canBuy: boolean;
  saysInStock: boolean;
  saysOutOfStock: boolean;
  prices: string[];
}

/**
 * Finds the visible option pickers and tags them so that they can be used afterwards.
 * Relies on form controls and ARIA roles only; it does not guess from class names.
 */
export function scanOptions(page: Page): Promise<OptionGroup[]> {
  return page.evaluate(() => {
    for (const old of document.querySelectorAll("[data-snapshot-group], [data-snapshot-item]")) {
      old.removeAttribute("data-snapshot-group");
      old.removeAttribute("data-snapshot-item");
    }
    const clean = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
    const isDisabled = (el: Element) => el.matches(":disabled") || el.getAttribute("aria-disabled") === "true";
    const labelledBy = (el: Element) =>
      (el.getAttribute("aria-labelledby") ?? "")
        .split(/\s+/)
        .map((id) => (id ? document.getElementById(id)?.textContent : ""))
        .join(" ");

    const groups: OptionGroup[] = [];
    function add(
      container: Element,
      kind: OptionGroup["kind"],
      names: Array<string | null | undefined>,
      elements: Element[],
      read: (el: Element) => { label: string | null | undefined; selected: boolean },
    ): void {
      if (!container.checkVisibility() || container.hasAttribute("data-snapshot-group")) return;
      const index = groups.length;
      container.setAttribute("data-snapshot-group", String(index));
      const items = elements.map((el, i) => {
        el.setAttribute("data-snapshot-item", `${index}:${i}`);
        const { label, selected } = read(el);
        const raw = clean(label);
        const text = raw.replace(/[\s\-–—(:,]*(sold out|out of stock|unavailable)\)?$/i, "");
        const soldOut = /(sold out|out of stock)\)?$/i.test(raw);
        const disabled = isDisabled(el) || /unavailable\)?$/i.test(raw);
        return { index: i, label: text, disabled, soldOut, selected };
      });
      groups.push({ index, kind, names: names.map(clean).filter(Boolean), items: items.filter((i) => i.label) });
    }

    for (const select of document.querySelectorAll("select")) {
      // Options without a value are prompts such as "Choose an option".
      const options = [...select.options].filter((option) => option.value !== "");
      add(
        select,
        "select",
        [labelledBy(select), select.ariaLabel, ...[...select.labels].map((l) => l.textContent), select.name],
        options,
        (el) => ({ label: el.textContent, selected: (el as HTMLOptionElement).selected }),
      );
    }

    const radios = new Map<string, HTMLInputElement[]>();
    const forms = [...document.forms];
    for (const radio of document.querySelectorAll<HTMLInputElement>("input[type=radio]")) {
      const key = `${radio.form ? forms.indexOf(radio.form) : -1} ${radio.name}`;
      radios.set(key, [...(radios.get(key) ?? []), radio]);
    }
    for (const inputs of radios.values()) {
      const first = inputs[0]!;
      let container: Element = first.parentElement!;
      while (!inputs.every((input) => container.contains(input))) container = container.parentElement!;
      const named = first.closest("fieldset, [role=radiogroup]");
      if (named && inputs.every((input) => named.contains(input))) container = named;
      add(
        container,
        "buttons",
        [labelledBy(container), container.ariaLabel, container.querySelector("legend")?.textContent, first.name],
        inputs,
        (el) => {
          const input = el as HTMLInputElement;
          return { label: input.labels?.[0]?.textContent?.trim() || input.ariaLabel || input.value, selected: input.checked };
        },
      );
    }

    const choice = ":is([role=radio], [role=option], button[aria-pressed], button[aria-checked]):not(input, option)";
    for (const container of document.querySelectorAll("[role=radiogroup], [role=listbox], [role=group], fieldset")) {
      const elements = [...container.querySelectorAll(choice)];
      if (elements.length === 0) continue;
      add(
        container,
        "buttons",
        [labelledBy(container), container.ariaLabel, container.querySelector("legend")?.textContent],
        elements,
        (el) => ({
          label: el.ariaLabel || el.textContent?.trim() || el.getAttribute("title"),
          selected: [el.ariaChecked, el.ariaSelected, el.ariaPressed].includes("true"),
        }),
      );
    }
    return groups;
  });
}

export async function chooseItem(page: Page, group: OptionGroup, item: OptionItem): Promise<void> {
  const element = page.locator(`[data-snapshot-item="${group.index}:${item.index}"]`);
  if (group.kind === "select") {
    const position = await element.evaluate((el) => (el as HTMLOptionElement).index);
    await page.locator(`[data-snapshot-group="${group.index}"]`).selectOption({ index: position }, { timeout: 2_000 });
  } else {
    // A scripted click also reaches radio buttons hidden behind swatches, or a page behind a banner.
    await element.evaluate((el) => (el as HTMLElement).click(), undefined, { timeout: 2_000 });
  }
}

/**
 * Reads what the page shows next to the given groups. Looks in the smallest part of the page
 * that holds them all plus some sign of availability, so other products are left out.
 */
export function readOutcome(page: Page, groupIndexes: number[]): Promise<VisibleOutcome> {
  return page.evaluate((indexes) => {
    const BUY = /^(add to (cart|bag|basket|trolley)|buy( it)? now)$/i;
    const OUT = /^(currently )?(sold out|out of stock)[.!]?$/i;
    const IN = /^in stock[.!]?$/i;
    const PRICE = /^(?:[A-Z]{3} ?|[A-Z]{0,2}[$€£¥₹] ?)\d[\d.,]*$|^\d[\d.,]* ?(?:[€£]|[A-Z]{3})$/;
    const clean = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();

    function visibleTexts(scope: Element): Array<{ el: Element; text: string }> {
      return [...scope.querySelectorAll("*")]
        .filter((el) => !el.matches("script, style, option") && !el.closest("[data-snapshot-item], label"))
        .map((el) => ({ el, text: clean(el instanceof HTMLInputElement ? el.value : el.textContent) }))
        .filter(({ el, text }) => text.length > 0 && text.length < 40 && el.checkVisibility({ visibilityProperty: true }));
    }
    const isStruck = (el: Element) => {
      for (let at: Element | null = el; at; at = at.parentElement) {
        if (getComputedStyle(at).textDecorationLine.includes("line-through")) return true;
      }
      return [...el.children].some((child) => getComputedStyle(child).textDecorationLine.includes("line-through"));
    };
    const pricesIn = (scope: Element) => [
      ...new Set(visibleTexts(scope).filter(({ el, text }) => PRICE.test(text) && !isStruck(el)).map(({ text }) => text)),
    ];

    const groups = indexes.map((i) => document.querySelector(`[data-snapshot-group="${i}"]`)!);
    let scope: Element = groups[0]!.parentElement ?? document.body;
    const isUsable = (el: Element) =>
      groups.every((group) => el.contains(group)) &&
      visibleTexts(el).some(({ text }) => BUY.test(text) || OUT.test(text) || IN.test(text));
    while (scope.parentElement && !isUsable(scope)) scope = scope.parentElement;

    const texts = visibleTexts(scope);
    const buyButtons = texts.filter(({ el, text }) => el.matches("button, input, [role=button]") && BUY.test(text));

    let priceScope = scope;
    while (priceScope.parentElement && pricesIn(priceScope).length === 0) priceScope = priceScope.parentElement;

    return {
      groupsInBuyBox: [...scope.querySelectorAll("[data-snapshot-group]")].map((el) =>
        Number(el.getAttribute("data-snapshot-group")),
      ),
      canBuy: buyButtons.some(({ el }) => !el.matches(":disabled") && el.getAttribute("aria-disabled") !== "true"),
      saysInStock: texts.some(({ text }) => IN.test(text)),
      saysOutOfStock: texts.some(({ text }) => OUT.test(text)),
      prices: pricesIn(priceScope),
    };
  }, groupIndexes);
}
