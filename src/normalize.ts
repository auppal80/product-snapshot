import { schemaName } from "./jsonld.js";

/** "Colour", "color" and "https://schema.org/color" all give "color". */
export function optionKey(name: string): string {
  const key = (schemaName(name) ?? "").normalize("NFKC").toLowerCase().replace(/[\s_-]+/g, "");
  return key === "colour" ? "color" : key;
}

const LETTER_SIZES: Record<string, string> = {
  extrasmall: "xs", xsmall: "xs",
  small: "s", medium: "m", large: "l",
  extralarge: "xl", xlarge: "xl",
  xxlarge: "xxl", "2xlarge": "xxl", "2xl": "xxl",
  xxxlarge: "xxxl", "3xlarge": "xxxl", "3xl": "xxxl",
};

/**
 * Form used to compare option values. Deliberately strict: apart from case,
 * spacing and letter sizes ("Medium" = "M"), values must be the same.
 */
export function comparableValue(key: string, value: string): string {
  const plain = value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  if (key !== "size") return plain;
  const compact = plain.replace(/[\s-]+/g, "");
  return Object.hasOwn(LETTER_SIZES, compact) ? LETTER_SIZES[compact]! : plain;
}
