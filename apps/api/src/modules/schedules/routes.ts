import { Router } from 'express';
import { createExceptionSchema, leaveApprovalSchema, putScheduleSchema } from '@clinicq/shared';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validate } from '../../middleware/validate.js';
import * as controller from './controller.js';

export const schedulesRouter = Router();

const doctorIdParam = z.object({ id: z.string().uuid() });
const exceptionParam = z.object({ id: z.string().uuid(), exceptionId: z.string().uuid() });

schedulesRouter.get(
  '/:id/schedule',
  requireAuth,
  requireRole('admin', 'doctor'),
  validate({ params: doctorIdParam }),
  controller.getScheduleHandler,
);

schedulesRouter.put(
  '/:id/schedule',
  requireAuth,
  requireRole('admin'),
  validate({ params: doctorIdParam, body: putScheduleSchema }),
  controller.putScheduleHandler,
);

schedulesRouter.post(
  '/:id/schedule/draft',
  requireAuth,
  requireRole('admin'),
  validate({ params: doctorIdParam, body: putScheduleSchema }),
  controller.saveScheduleDraftHandler,
);

schedulesRouter.post(
  '/:id/schedule/publish',
  requireAuth,
  requireRole('admin'),
  validate({ params: doctorIdParam }),
  controller.publishScheduleDraftHandler,
);

schedulesRouter.post(
  '/:id/exceptions',
  requireAuth,
  requireRole('admin', 'doctor'),
  validate({ params: doctorIdParam, body: createExceptionSchema }),
  controller.createExceptionHandler,
);

schedulesRouter.patch(
  '/:id/exceptions/:exceptionId/approval',
  requireAuth,
  requireRole('admin'),
  validate({ params: exceptionParam, body: leaveApprovalSchema }),
  controller.approveExceptionHandler,
);

schedulesRouter.delete(
  '/:id/exceptions/:exceptionId',
  requireAuth,
  requireRole('admin'),
  validate({ params: exceptionParam }),
  controller.deleteExceptionHandler,
);
