import { logger } from '../config/logger.js';

export class RetryableTransactionError extends Error {
  public readonly retryable = true;
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'RetryableTransactionError';
  }
}

export function isRetryableDbError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if ((err as { retryable?: boolean }).retryable === true) return true;

  const maybeErr = err as {
    code?: string | number;
    message?: string;
    meta?: { code?: string | number; message?: string; target?: unknown };
  };
  const code = maybeErr.code;
  const metaCode = maybeErr.meta?.code;
  const msg = `${maybeErr.message ?? ''} ${maybeErr.meta?.message ?? ''}`;

  // Prisma write conflict / deadlock (MongoDB WriteConflict 112 / TransientTransactionError)
  if (
    code === 'P2034' ||
    code === 112 ||
    code === '112' ||
    code === 251 ||
    code === '251' ||
    metaCode === 112 ||
    metaCode === '112' ||
    metaCode === 251 ||
    metaCode === '251'
  ) {
    return true;
  }

  return (
    msg.includes('WriteConflict') ||
    msg.includes('TransientTransactionError') ||
    msg.includes('UnknownTransactionCommitResult') ||
    msg.includes('write conflict or a deadlock')
  );
}

/**
 * Executes a MongoDB transaction operation with bounded retries on write conflicts
 * (MongoDB code 112 / Prisma P2034 / TransientTransactionError) using jittered backoff.
 */
export async function withSerializableRetry<T>(
  operation: () => Promise<T>,
  maxRetries = 25,
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await operation();
    } catch (err) {
      attempt += 1;
      if (!isRetryableDbError(err) || attempt > maxRetries) {
        throw err;
      }
      const base = Math.min(80, 10 + attempt * 4);
      const backoffMs = base + Math.floor(Math.random() * 35);
      logger.warn(
        { attempt, backoffMs },
        'Retrying MongoDB transaction after write conflict',
      );
      await new Promise((r) => setTimeout(r, backoffMs));
    }
  }
}
