import { readFileSync, readdirSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launchOptions } from "../src/browser-loader.js";

// Checks that the 50 generated pages behave as answers.json says. This tests the pages, not the reader.

interface PickerDriver {
  host: string;
  items: string;
  label: "text" | "parent" | "title" | "alt";
}
interface Answer {
  id: string;
  options: Array<{ name: string; values: string[] }>;
  variants: Array<{ selected: Record<string, string>; price: number; status: string }>;
  drive: { pickers: PickerDriver[]; price: string; buy: string };
}

const folder = new URL("../fixtures/stores/", import.meta.url);
const answers: Answer[] = JSON.parse(readFileSync(new URL("answers.json", folder), "utf8"));

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch(launchOptions(process.env["SNAPSHOT_BROWSER"]));
});
afterAll(() => browser.close());

/** Lists a picker's choices, and chooses `value` if it is given. */
function usePicker(page: Page, picker: PickerDriver, value?: string): Promise<string[]> {
  return page.evaluate(
    ({ picker, value }) => {
      const items = [...document.querySelectorAll<HTMLElement>(`${picker.host} ${picker.items}`)];
      const labels = items.map((el) => {
        const raw = {
          text: el.textContent,
          parent: el.parentElement?.textContent,
          title: el.title,
          alt: el.querySelector("img")?.alt,
        }[picker.label];
        return (raw ?? "").replace(/[\s\-(]*Sold out\)?$/, "").trim();
      });
      const target = value === undefined ? undefined : items[labels.indexOf(value)];
      if (target instanceof HTMLOptionElement) {
        target.selected = true;
        target.closest("select")!.dispatchEvent(new Event("change", { bubbles: true }));
      } else target?.click();
      return labels;
    },
    { picker, value },
  );
}

it("has 50 pages, each with something in stock and something sold out", () => {
  expect(answers).toHaveLength(50);
  expect(readdirSync(folder).filter((f) => f.endsWith(".html"))).toHaveLength(50);
  for (const { variants } of answers) {
    expect(new Set(variants.map((v) => v.status))).toEqual(new Set(["in_stock", "out_of_stock"]));
  }
});

describe.concurrent("generated store pages", () => {
  it.for(answers)("$id", { timeout: 30_000 }, async ({ id, options, variants, drive }, { expect }) => {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent(readFileSync(new URL(`${id}.html`, folder), "utf8"));
    const [one, two] = drive.pickers;
    const [firstName, secondName] = options.map((o) => o.name.toLowerCase());

    const secondLists = new Set<string>();
    for (const first of new Set(variants.map((v) => v.selected[firstName!]!))) {
      const offered = variants.filter((v) => v.selected[firstName!] === first);
      await usePicker(page, one!, first);
      if (two) {
        const expected = offered.map((v) => v.selected[secondName!]!);
        await expect.poll(() => usePicker(page, two), { timeout: 5_000 }).toEqual(expected);
        secondLists.add(expected.join());
      }
      for (const variant of offered) {
        if (two) await usePicker(page, two, variant.selected[secondName!]);
        await expect
          .poll(async () => ({
            price: Number((await page.locator(drive.price).textContent())?.replace(/[^\d.]/g, "")),
            status: (await page.locator(drive.buy).isEnabled()) ? "in_stock" : "out_of_stock",
          }), { timeout: 5_000 })
          .toEqual({ price: variant.price, status: variant.status });
      }
    }
    if (two) expect(secondLists.size).toBeGreaterThan(1);
    expect(errors).toEqual([]);
    await page.close();
  });
});
