import { describe, expect, it, vi } from "vitest";
import { Limiter, QueueFullError } from "../src/limiter.js";
import { TtlCache } from "../src/ttl-cache.js";

describe("TtlCache", () => {
  it("reuses a value until it expires", async () => {
    let now = 0;
    const cache = new TtlCache<number>({ ttlMs: 100, maxEntries: 10, now: () => now });
    const load = vi.fn(async () => 1);
    expect(await cache.getOrLoad("a", load)).toEqual({ value: 1, cached: false });
    now = 99;
    expect(await cache.getOrLoad("a", load)).toEqual({ value: 1, cached: true });
    now = 100;
    expect(await cache.getOrLoad("a", load)).toEqual({ value: 1, cached: false });
  });

  it("shares one load between simultaneous callers, and does not keep failures", async () => {
    const cache = new TtlCache<number>({ ttlMs: 100, maxEntries: 10 });
    const load = vi.fn(async (): Promise<number> => { throw new Error("down"); });
    const results = await Promise.allSettled([cache.getOrLoad("a", load), cache.getOrLoad("a", load)]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(load).toHaveBeenCalledTimes(1);
    expect((await cache.getOrLoad("a", async () => 2)).value).toBe(2);
  });

  it("drops the oldest entry when full", async () => {
    const cache = new TtlCache<string>({ ttlMs: 1000, maxEntries: 2 });
    for (const key of ["a", "b", "c"]) await cache.getOrLoad(key, async () => key);
    expect((await cache.getOrLoad("c", async () => "")).cached).toBe(true);
    expect((await cache.getOrLoad("a", async () => "")).cached).toBe(false);
  });
});

describe("Limiter", () => {
  it("caps running and waiting tasks, and frees slots after failures", async () => {
    const limiter = new Limiter(2, 2);
    let active = 0;
    let peak = 0;
    const task = async () => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      throw new Error("failed");
    };
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => limiter.run(task)));
    expect(peak).toBe(2);
    expect((results[4] as PromiseRejectedResult).reason).toBeInstanceOf(QueueFullError);
    expect(await limiter.run(async () => "ok")).toBe("ok");
  });
});
