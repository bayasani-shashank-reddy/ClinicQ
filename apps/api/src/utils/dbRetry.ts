import { logger } from '../config/logger.js';

function isRetryablePgCode(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: string; meta?: { code?: string } }).code;
  const metaCode = (err as { meta?: { code?: string } }).meta?.code;
  return (
    code === '40001' ||
    code === '40P01' ||
    metaCode === '40001' ||
    metaCode === '40P01' ||
    code === 'P2034'
  );
}

/**
 * Executes a transaction operation with bounded retries on PostgreSQL serialization
 * failures (40001 / P2034) and deadlocks (40P01), using small jittered backoff.
 */
export async function withSerializableRetry<T>(
  operation: () => Promise<T>,
  maxRetries = 3,
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await operation();
    } catch (err) {
      attempt += 1;
      if (!isRetryablePgCode(err) || attempt > maxRetries) {
        throw err;
      }
      const backoffMs = 15 * attempt + Math.floor(Math.random() * 25);
      logger.warn(
        { attempt, backoffMs },
        'Retrying database transaction after serialization conflict',
      );
      await new Promise((r) => setTimeout(r, backoffMs));
    }
  }
}
