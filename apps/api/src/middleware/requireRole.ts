import type { NextFunction, Request, Response } from 'express';
import type { Role } from '@clinicq/shared';
import { AppError } from '../utils/AppError.js';

export function requireRole(...allowedRoles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      next(new AppError(403, 'FORBIDDEN', 'You do not have permission for this action'));
      return;
    }
    if (req.user.role !== 'patient' && req.user.role !== 'system_admin' && !req.user.clinicId) {
      next(new AppError(403, 'FORBIDDEN', 'Staff account is missing clinic scope'));
      return;
    }
    next();
  };
}
