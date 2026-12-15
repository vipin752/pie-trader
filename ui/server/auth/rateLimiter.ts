/** Fixed-window attempt counter for login routes. In memory and bounded. */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly maxAttempts: number,
    private readonly windowMs: number,
    private readonly maxKeys = 10_000
  ) {}

  get size(): number {
    return this.hits.size;
  }

  /** Counts one attempt. Returns false once the limit is passed. */
  allow(key: string, now = Date.now()): boolean {
    const current = this.hits.get(key);
    if (current && current.resetAt > now) {
      current.count += 1;
      return current.count <= this.maxAttempts;
    }
    if (this.hits.size >= this.maxKeys) {
      for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
      // Still full of live entries: drop the oldest, so memory stays bounded.
      if (this.hits.size >= this.maxKeys) this.hits.delete(this.hits.keys().next().value!);
    }
    this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
    return true;
  }
}
