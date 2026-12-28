import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Role, StaffPermission } from '@clinicq/shared';
import { env } from '../config/env.js';
import type { AuthUser } from '../types/express.d.ts';
import { AppError } from '../utils/AppError.js';
import { resolveStaffPermissions } from './requirePermission.js';

interface AccessTokenPayload {
  sub: string;
  role: Role;
  clinicId: string | null;
  permissions?: Partial<Record<StaffPermission, boolean>>;
  type: 'access';
}

type TokenParseResult = { ok: true; user: AuthUser } | { ok: false; message: string };

function verifyAccessHeader(header: string | undefined): TokenParseResult {
  if (!header || !header.startsWith('Bearer ')) {
    return { ok: false, message: 'Missing or invalid authorization token' };
  }

  const token = header.slice(7).trim();
  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET) as AccessTokenPayload;
    if (decoded.type !== 'access' || !decoded.sub || !decoded.role) {
      return { ok: false, message: 'Invalid access token' };
    }
    return {
      ok: true,
      user: {
        sub: decoded.sub,
        role: decoded.role,
        clinicId: decoded.clinicId ?? null,
        permissions: decoded.permissions ?? resolveStaffPermissions(decoded.role),
      },
    };
  } catch {
    return { ok: false, message: 'Access token expired or invalid' };
  }
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const result = verifyAccessHeader(req.header('authorization'));
  if (!result.ok) {
    next(new AppError(401, 'UNAUTHORIZED', result.message));
    return;
  }
  req.user = result.user;
  next();
}

export function optionalAuth(req: Request, _res: Response, next: NextFunction): void {
  const result = verifyAccessHeader(req.header('authorization'));
  if (result.ok) {
    req.user = result.user;
  }
  next();
}
