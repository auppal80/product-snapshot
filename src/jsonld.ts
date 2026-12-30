import { Parser } from "htmlparser2";
import { decodeHTML } from "entities";

export type JsonObject = Record<string, unknown>;

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** JSON-LD lets any property hold one value or a list of them. */
export function asList(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** Reads a scalar as clean text. Pages often HTML-escape text inside JSON-LD. */
export function text(value: unknown): string | null {
  if (Array.isArray(value)) return text(value[0]);
  if (isObject(value) && "@value" in value) return text(value["@value"]);
  if (typeof value === "number") return String(value);
  if (typeof value !== "string") return null;
  return decodeHTML(value).replace(/\s+/g, " ").trim() || null;
}

/** "https://schema.org/InStock", "schema:InStock" and "InStock" all give "InStock". */
export function schemaName(value: unknown): string | null {
  const raw = isObject(value) ? value["@id"] : value;
  if (typeof raw !== "string") return null;
  return raw.trim().replace(/^(https?:\/\/(www\.)?schema\.org\/|schema:)/i, "") || null;
}

export function hasType(node: JsonObject, type: string): boolean {
  return asList(node["@type"]).some((t) => schemaName(t) === type);
}

export function extractJsonLd(html: string): { blocks: unknown[]; invalidBlocks: number } {
  const sources: string[] = [];
  let current: string | null = null;
  const parser = new Parser({
    onopentag(name, attributes) {
      const type = attributes["type"]?.split(";")[0]?.trim().toLowerCase();
      if (name === "script" && type === "application/ld+json") current = "";
    },
    ontext(chunk) {
      if (current !== null) current += chunk;
    },
    onclosetag(name) {
      if (name === "script" && current !== null) {
        sources.push(current);
        current = null;
      }
    },
  });
  parser.end(html);

  const blocks: unknown[] = [];
  let invalidBlocks = 0;
  for (const source of sources) {
    if (!source.trim()) continue;
    try {
      blocks.push(parseLenient(source));
    } catch {
      invalidBlocks++;
    }
  }
  return { blocks, invalidBlocks };
}

/** Allows comment or CDATA wrappers, a final semicolon, and raw line breaks inside strings. */
function parseLenient(source: string): unknown {
  try {
    return JSON.parse(source);
  } catch {
    const cleaned = source
      .replace(/[\u0000-\u001f\ufeff]/g, " ")
      .replace(/^\s*(?:\/\*\s*|\/\/\s*)?(?:<!--|<!\[CDATA\[)(?:\s*\*\/)?/, "")
      .replace(/(?:\/\*\s*|\/\/\s*)?(?:-->|\]\]>)(?:\s*\*\/)?\s*$/, "")
      .replace(/;\s*$/, "");
    return JSON.parse(cleaned);
  }
}

/** Follows `{"@id": "..."}` references between the JSON-LD blocks of one page. */
export class Graph {
  readonly #definitions = new Map<string, JsonObject>();

  constructor(readonly blocks: unknown[]) {
    const pending: unknown[] = [...blocks];
    while (pending.length > 0) {
      const value = pending.pop();
      if (Array.isArray(value)) {
        for (const item of value) pending.push(item);
      } else if (isObject(value)) {
        const id = value["@id"];
        if (typeof id === "string" && !isReference(value)) {
          const known = this.#definitions.get(id);
          // If an @id is described more than once, the fullest description wins.
          if (!known || Object.keys(value).length > Object.keys(known).length) {
            this.#definitions.set(id, value);
          }
        }
        for (const item of Object.values(value)) pending.push(item);
      }
    }
  }

  /** The objects held by a property, with references followed. Plain strings are dropped. */
  objects(value: unknown): JsonObject[] {
    return asList(value).filter(isObject).map((node) => this.resolve(node));
  }

  resolve(node: JsonObject): JsonObject {
    const id = node["@id"];
    if (typeof id !== "string" || !isReference(node)) return node;
    return this.#definitions.get(id) ?? node;
  }
}

function isReference(node: JsonObject): boolean {
  return Object.keys(node).every((key) => key === "@id" || key === "@type");
}
