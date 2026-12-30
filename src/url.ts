const TRACKING_PARAM = /^(utm_.*|gclid|gbraid|wbraid|fbclid|msclkid|srsltid|_ga|_gl)$/i;

export function resolveUrl(value: unknown, base: string): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim(), base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** Page identity: ignores scheme, "www.", a final slash, the fragment and tracking parameters. */
export function pageKey(href: string): string {
  const url = new URL(href);
  const query = [...url.searchParams]
    .filter(([name]) => !TRACKING_PARAM.test(name))
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .sort();
  return `${pathKey(href)}?${query.join("&")}`;
}

/** Like `pageKey`, but ignores the whole query. */
export function pathKey(href: string): string {
  const url = new URL(href);
  return url.host.replace(/^www\./, "") + url.pathname.replace(/\/+$/, "");
}
