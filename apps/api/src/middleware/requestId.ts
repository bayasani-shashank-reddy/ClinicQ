import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const traceparent = req.header('traceparent');
  const traceId = traceparent?.split('-')[1];
  const incoming = req.header('x-request-id');
  const requestId =
    incoming && incoming.trim().length > 0
      ? incoming.trim()
      : traceId && traceId.length === 32
        ? traceId
        : crypto.randomUUID();
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}
