export interface Config {
  host: string;
  port: number;
  /** Hosts the API may load, including the port when it is not the default one. */
  allowedHosts: ReadonlySet<string>;
  cacheTtlMs: number;
  maxConcurrentLoads: number;
  /** Installed browser to use; undefined means the one Playwright downloads. */
  browser: string | undefined;
}

export function readConfig(env: Record<string, string | undefined>): Config {
  return {
    host: env["HOST"] || "127.0.0.1",
    port: integer(env, "PORT", 3000, 0, 65_535),
    allowedHosts: new Set(
      (env["ALLOWED_HOSTS"] ?? "")
        .split(",")
        .map((host) => host.trim().toLowerCase())
        .filter(Boolean),
    ),
    cacheTtlMs: integer(env, "CACHE_TTL_SECONDS", 300, 0, 86_400) * 1000,
    maxConcurrentLoads: integer(env, "MAX_CONCURRENT_LOADS", 4, 1, 64),
    browser: env["SNAPSHOT_BROWSER"]?.trim() || undefined,
  };
}

function integer(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}, got "${raw}"`);
  }
  return value;
}
