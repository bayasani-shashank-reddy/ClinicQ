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
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') {
    return false;
  }
  if (!indexOrConstraint) return true;
  const target = err.meta?.target;
  if (typeof target === 'string') {
    return target.includes(indexOrConstraint);
  }
  if (Array.isArray(target)) {
    return target.some((t) => String(t).includes(indexOrConstraint));
  }
  return false;
}
