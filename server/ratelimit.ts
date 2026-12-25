import type { Redis } from "ioredis";
import { randomUUID } from "node:crypto";

/** Sliding-window limiter. With Redis the window is shared, so a fan cannot dodge it by reaching another instance. */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  private sweep = setInterval(() => this.prune(), 60_000).unref();

  constructor(private redis: Redis | null) {}

  /** Records an attempt. Returns 0 when allowed, otherwise the seconds to wait. */
  async take(key: string, limit: number, windowMs: number): Promise<number> {
    if (this.redis) {
      try {
        const wait = (await this.redis.eval(LUA, 1, `rl:${key}`, Date.now(), windowMs, limit, randomUUID())) as number;
        return Math.ceil(wait / 1000);
      } catch {
        // Redis is down: limit within this instance rather than not at all.
      }
    }
    const now = Date.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => t > now - windowMs);
    if (recent.length >= limit) return Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
    recent.push(now);
    this.hits.set(key, recent);
    return 0;
  }

  private prune() {
    // The longest window in use is five minutes.
    for (const [key, times] of this.hits) if (times[times.length - 1] < Date.now() - 300_000) this.hits.delete(key);
  }

  close() {
    clearInterval(this.sweep);
  }
}

const LUA = `
local now, window, limit = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
if redis.call('ZCARD', KEYS[1]) >= limit then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return math.max(1, tonumber(oldest[2]) + window - now)
end
redis.call('ZADD', KEYS[1], now, ARGV[4])
redis.call('PEXPIRE', KEYS[1], window)
return 0`;
