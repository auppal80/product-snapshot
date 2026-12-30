export class QueueFullError extends Error {
  constructor() {
    super("Too many page loads are waiting; try again shortly.");
    this.name = "QueueFullError";
  }
}

/** Runs at most `maxActive` tasks at once, keeps up to `maxQueued` waiting, and rejects the rest. */
export class Limiter {
  #active = 0;
  readonly #waiting: Array<() => void> = [];

  constructor(
    private readonly maxActive: number,
    private readonly maxQueued: number,
  ) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.#active >= this.maxActive) {
      if (this.#waiting.length >= this.maxQueued) throw new QueueFullError();
      // The finishing task hands over its slot, so #active does not change here.
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    } else {
      this.#active++;
    }
    try {
      return await task();
    } finally {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#active--;
    }
  }
}
