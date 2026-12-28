import type { NextFunction, Request, Response } from 'express';
import {
  DEFAULT_STAFF_PERMISSIONS,
  STAFF_PERMISSIONS,
  type Role,
  type StaffPermission,
} from '@clinicq/shared';
import { AppError } from '../utils/AppError.js';

/**
 * Merges role default capabilities with per-user JSON overrides stored in `users.permissions`.
 */
export function resolveStaffPermissions(
  role: Role,
  rawPermissions?: unknown,
): Partial<Record<StaffPermission, boolean>> {
  const base: Partial<Record<StaffPermission, boolean>> = {
    ...(DEFAULT_STAFF_PERMISSIONS[role] ?? {}),
  };
  if (rawPermissions && typeof rawPermissions === 'object' && !Array.isArray(rawPermissions)) {
    const record = rawPermissions as Record<string, unknown>;
    for (const key of STAFF_PERMISSIONS) {
      if (typeof record[key] === 'boolean') {
        base[key] = record[key];
      }
    }
  }
  return base;
}

/**
 * Checks whether an authenticated staff member holds a specific capability flag.
 */
export function hasEffectivePermission(
  user: Request['user'] | undefined,
  permission: StaffPermission,
): boolean {
  if (!user) return false;
  if (user.role === 'system_admin') return true;
  const override = user.permissions?.[permission];
  if (typeof override === 'boolean') {
    return override;
  }
  return Boolean(DEFAULT_STAFF_PERMISSIONS[user.role]?.[permission]);
}

export function requirePermission(permission: StaffPermission) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
      return;
    }
    if (!hasEffectivePermission(req.user, permission)) {
      next(
        new AppError(403, 'INSUFFICIENT_PERMISSION', `Missing required capability: ${permission}`),
      );
      return;
    }
    next();
  };
}
