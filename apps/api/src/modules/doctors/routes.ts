import { Router } from 'express';
import {
  bulkClosureSchema,
  createDoctorSchema,
  reassignDoctorSchema,
  updateDoctorSchema,
} from '@clinicq/shared';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validate } from '../../middleware/validate.js';
import * as controller from './controller.js';

export const doctorsRouter = Router();

const idParamSchema = z.object({ id: z.string().uuid() });

doctorsRouter.get(
  '/',
  requireAuth,
  requireRole('admin', 'receptionist', 'doctor'),
  controller.listDoctorsHandler,
);
doctorsRouter.post(
  '/',
  requireAuth,
  requireRole('admin'),
  validate({ body: createDoctorSchema }),
  controller.createDoctorHandler,
);
doctorsRouter.post(
  '/bulk-exceptions',
  requireAuth,
  requireRole('admin'),
  validate({ body: bulkClosureSchema }),
  controller.bulkClosureHandler,
);
doctorsRouter.post(
  '/:id/reassign',
  requireAuth,
  requireRole('admin', 'receptionist', 'doctor'),
  requirePermission('canReassignDoctors'),
  validate({ params: idParamSchema, body: reassignDoctorSchema }),
  controller.reassignDoctorHandler,
);
doctorsRouter.patch(
  '/:id',
  requireAuth,
  requireRole('admin'),
  validate({ params: idParamSchema, body: updateDoctorSchema }),
  controller.updateDoctorHandler,
);
doctorsRouter.delete(
  '/:id',
  requireAuth,
  requireRole('admin'),
  validate({ params: idParamSchema }),
  controller.deleteDoctorHandler,
);
