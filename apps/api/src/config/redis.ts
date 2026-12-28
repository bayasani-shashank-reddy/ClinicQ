import { Redis } from 'ioredis';
import { env } from './env.js';
import { logger } from './logger.js';

/**
 * Fast-failing Redis client for HTTP-path operations (slot holds, rate limits, OTP).
 * enableOfflineQueue=false + short commandTimeout ensure that if Redis goes down,
 * booking requests fail open immediately rather than stalling behind socket timeouts.
 */
export const redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: 1,
  connectTimeout: 2000,
  commandTimeout: 1000,
  enableOfflineQueue: false,
  retryStrategy(times) {
    return Math.min(times * 250, 3000);
  },
});

redis.on('error', (err) => {
  logger.warn({ err: err.message }, 'Redis client error');
});

export function isRedisAvailable(): boolean {
  return redis.status === 'ready';
}

export function createBullRedisConnection(): Redis {
  const conn = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });
  conn.on('error', (err) => {
    logger.warn({ err: err.message }, 'BullMQ Redis connection error');
  });
  return conn;
}
