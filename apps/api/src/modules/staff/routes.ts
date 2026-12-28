import { Router } from 'express';
import { createStaffMemberSchema, updateStaffMemberSchema } from '@clinicq/shared';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validate } from '../../middleware/validate.js';
import * as controller from './controller.js';

export const staffRouter = Router();

const idParamSchema = z.object({ id: z.string().uuid() });

staffRouter.get('/', requireAuth, requireRole('admin'), controller.listStaffHandler);
staffRouter.post(
  '/',
  requireAuth,
  requireRole('admin'),
  requirePermission('canManageStaff'),
  validate({ body: createStaffMemberSchema }),
  controller.createStaffHandler,
);
staffRouter.patch(
  '/:id',
  requireAuth,
  requireRole('admin'),
  requirePermission('canManageStaff'),
  validate({ params: idParamSchema, body: updateStaffMemberSchema }),
  controller.updateStaffHandler,
);
