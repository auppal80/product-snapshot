import { setTimeout as sleep } from "node:timers/promises";
import type { LoadOptions, PageResult, Reason } from "./types.js";

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 250;
const MAX_REDIRECTS = 5;
const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

type Attempt = PageResult & { retry?: boolean; retryAfterMs?: number };

export async function fetchPage(url: string, options: LoadOptions = {}): Promise<PageResult> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  const retries = options.retries ?? DEFAULT_RETRIES;
  const baseDelay = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;

  try {
    for (let attempt = 0; ; attempt++) {
      const { retry, retryAfterMs, ...result } = await loadOnce(url, options, signal);
      if (!retry || attempt >= retries) return result;
      // Waiting longer than the timeout allows is ended by the signal.
      await sleep(Math.max(baseDelay * 2 ** attempt, retryAfterMs ?? 0), undefined, { signal });
    }
  } catch (error) {
    // The caller cancelling is not a finding about the page.
    options.signal?.throwIfAborted();
    if (timeout.aborted) return failure(url, "fetch_failed", "The page did not load before the timeout.");
    throw error;
  }
}

/** One attempt. Throws only when `signal` aborts. */
async function loadOnce(start: string, options: LoadOptions, signal: AbortSignal): Promise<Attempt> {
  const fetchFn = options.fetch ?? globalThis.fetch;
  let url = start;
  try {
    // Redirects are followed by hand so that each target is checked before it is requested.
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      signal.throwIfAborted();
      if (options.allowUrl && !options.allowUrl(new URL(url))) {
        return failure(url, "url_not_allowed", `Loading pages from ${new URL(url).host} is not allowed.`);
      }
      const response = await fetchFn(url, {
        headers: { accept: "text/html,application/xhtml+xml", ...options.headers },
        redirect: "manual",
        signal,
      });

      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        const target = URL.canParse(location, url) ? new URL(location, url) : null;
        if (target?.protocol !== "http:" && target?.protocol !== "https:") {
          return failure(url, "fetch_failed", "The page redirects to an invalid address.");
        }
        url = target.href;
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        const seconds = Number(response.headers.get("retry-after") ?? 0);
        return {
          ...failure(url, "http_error", `The page responded with HTTP ${response.status}.`),
          retry: RETRYABLE_STATUS.has(response.status),
          retryAfterMs: seconds > 0 ? seconds * 1000 : 0,
        };
      }
      const contentType = response.headers.get("content-type") ?? "";
      if (contentType && !/^\s*(text\/html|application\/xhtml\+xml)\b/i.test(contentType)) {
        await response.body?.cancel();
        return failure(url, "not_html", `The URL returned ${contentType}, not an HTML page.`);
      }
      const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
      const bytes = await readBody(response, maxBytes);
      if (!bytes) return failure(url, "fetch_failed", `The page is larger than ${maxBytes} bytes.`);
      return { ok: true, url, html: decode(bytes, contentType) };
    }
    return failure(url, "fetch_failed", `The page redirected more than ${MAX_REDIRECTS} times.`);
  } catch (error) {
    signal.throwIfAborted();
    return { ...failure(url, "fetch_failed", `The page could not be loaded: ${describe(error)}.`), retry: true };
  }
}

function failure(url: string, code: Reason["code"], message: string): PageResult & { ok: false } {
  return { ok: false, url, reason: { code, message } };
}

/** Returns null when the body is larger than `maxBytes`. */
async function readBody(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body) {
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > maxBytes) return null;
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks);
}

function decode(bytes: Uint8Array, contentType: string): string {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  const charset = /charset\s*=\s*["']?([\w-]+)/i;
  const label = charset.exec(contentType)?.[1] ?? charset.exec(head)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes); // unrecognized charset label
  }
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error && error.cause.message ? error.cause.message : error.message;
}
