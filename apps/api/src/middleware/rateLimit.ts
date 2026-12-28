import type { NextFunction, Request, Response } from 'express';
import { isRedisAvailable, redis } from '../config/redis.js';
import { logger } from '../config/logger.js';
import { AppError } from '../utils/AppError.js';

interface RateLimitOptions {
  prefix: string;
  windowSeconds: number;
  maxRequests: number;
  keyGenerator: (req: Request) => string;
  message?: string;
  /**
   * When true, falls back to a local in-memory counter if Redis is unavailable
   * instead of failing open completely (used on OTP / login endpoints).
   */
  inMemoryFallbackWhenRedisDown?: boolean;
}

const memoryBuckets = new Map<string, { count: number; expiresAtMs: number }>();

function checkInMemoryFallback(key: string, windowMs: number, _maxRequests: number): number {
  const now = Date.now();
  const existing = memoryBuckets.get(key);
  if (!existing || existing.expiresAtMs <= now) {
    if (memoryBuckets.size > 5000) {
      memoryBuckets.clear();
    }
    memoryBuckets.set(key, { count: 1, expiresAtMs: now + windowMs });
    return 1;
  }
  existing.count += 1;
  return existing.count;
}

/**
 * O(1) Redis-backed weighted two-bucket sliding-window rate limiter.
 * Prevents Redis ZSET resize stalls under high load while maintaining smooth sliding bursts.
 * Auth endpoints optionally fall back to an in-memory window if Redis disconnects.
 */
export function rateLimit(options: RateLimitOptions) {
  const windowMs = options.windowSeconds * 1000;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const identity = options.keyGenerator(req);
    const nowMs = Date.now();

    if (!isRedisAvailable()) {
      if (options.inMemoryFallbackWhenRedisDown) {
        const memCount = checkInMemoryFallback(
          `${options.prefix}:${identity}`,
          windowMs,
          options.maxRequests,
        );
        res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
        res.setHeader('X-RateLimit-Remaining', String(Math.max(0, options.maxRequests - memCount)));
        if (memCount > options.maxRequests) {
          next(
            new AppError(
              429,
              'RATE_LIMITED',
              options.message ?? 'Too many requests, please try again shortly',
            ),
          );
          return;
        }
        next();
        return;
      }

      logger.warn({ prefix: options.prefix }, 'Redis unavailable; rate limiter failing open');
      next();
      return;
    }

    const currentBucket = Math.floor(nowMs / windowMs);
    const previousBucket = currentBucket - 1;
    const elapsedRatio = (nowMs % windowMs) / windowMs;
    const currKey = `rl_sw:${options.prefix}:${identity}:${currentBucket}`;
    const prevKey = `rl_sw:${options.prefix}:${identity}:${previousBucket}`;

    try {
      const results = await redis
        .multi()
        .incr(currKey)
        .pexpire(currKey, windowMs * 2)
        .get(prevKey)
        .exec();

      const currCount = Number(results?.[0]?.[1] ?? 1);
      const prevCount = Number(results?.[2]?.[1] ?? 0);
      const estimatedCount = Math.ceil(prevCount * (1 - elapsedRatio) + currCount);
      const remaining = Math.max(0, options.maxRequests - estimatedCount);

      res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
      res.setHeader('X-RateLimit-Remaining', String(remaining));

      if (estimatedCount > options.maxRequests) {
        next(
          new AppError(
            429,
            'RATE_LIMITED',
            options.message ?? 'Too many requests, please try again shortly',
          ),
        );
        return;
      }
      next();
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err), prefix: options.prefix },
        'Rate limiter Redis error; failing open',
      );
      next();
    }
  };
}

/**
 * Uses Express `req.ip` (which safely honors `trust proxy` configuration) instead of blindly
 * trusting client-spoofed `X-Forwarded-For` headers.
 */
export function clientIp(req: Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}
