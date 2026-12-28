import { Prisma } from '@prisma/client';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function isPrismaUniqueViolation(err: unknown, indexOrConstraint?: string): boolean {
  if (!err || typeof err !== 'object') return false;

  let isUnique = false;
  let targetText = '';

  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
    isUnique = true;
    const target = err.meta?.target;
    if (typeof target === 'string') {
      targetText = target;
    } else if (Array.isArray(target)) {
      targetText = target.map(String).join(',');
    }
    targetText = `${targetText} ${err.message}`;
  } else {
    const rawCode = (err as { code?: number | string }).code;
    const msg = (err as { message?: string }).message ?? '';
    if (rawCode === 11000 || msg.includes('E11000 duplicate key')) {
      isUnique = true;
      targetText = msg;
    }
  }

  if (!isUnique) return false;
  if (!indexOrConstraint) return true;
  return targetText.includes(indexOrConstraint);
}
