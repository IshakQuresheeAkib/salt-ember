import type { NextFunction, Request, Response } from "express";

export interface RateLimiterOptions {
  windowMs: number;
  max: number;
  maxKeys?: number;
  keyFn?: (req: Request) => string;
  now?: () => Date;
}

const DEFAULT_MAX_KEYS = 1000;
const SWEEP_INTERVAL_MS = 60_000;

export interface RateLimiterMiddleware {
  (req: Request, res: Response, next: NextFunction): void;
  size(): number;
}

// ponytail: in-memory sliding-window Map with hard key cap; move to Redis/Postgres if scaled past 1 VPS instance
export function createRateLimiter(options: RateLimiterOptions): RateLimiterMiddleware {
  const { windowMs, max } = options;
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  const now = options.now ?? (() => new Date());
  const keyFn =
    options.keyFn ?? ((req: Request) => req.ip || req.socket.remoteAddress || "unknown");

  const buckets = new Map<string, number[]>();
  let lastSweepMs = 0;

  const middleware = ((req: Request, res: Response, next: NextFunction): void => {
    const nowMs = now().getTime();
    const cutoff = nowMs - windowMs;

    if (buckets.size >= maxKeys && nowMs - lastSweepMs >= Math.min(windowMs, SWEEP_INTERVAL_MS)) {
      lastSweepMs = nowMs;
      for (const [k, stamps] of buckets) {
        const fresh = stamps.filter((t) => t > cutoff);
        if (fresh.length === 0) buckets.delete(k);
        else buckets.set(k, fresh);
      }
    }

    const key = keyFn(req);
    const existing = buckets.get(key);
    if (!existing && buckets.size >= maxKeys) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey !== undefined) buckets.delete(oldestKey);
    }

    const recent = (existing ?? []).filter((t) => t > cutoff);

    if (recent.length >= max) {
      const retryAfterSec = Math.max(1, Math.ceil((recent[0] + windowMs - nowMs) / 1000));
      buckets.set(key, recent);
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({ error: "RATE_LIMITED" });
      return;
    }

    recent.push(nowMs);
    buckets.set(key, recent);
    next();
  }) as RateLimiterMiddleware;

  middleware.size = () => buckets.size;
  return middleware;
}
