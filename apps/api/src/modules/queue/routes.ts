import { Router } from 'express';
import {
  fairnessPolicyUpdateSchema,
  pauseQueueSchema,
  qrCheckInSchema,
  queueMineQuerySchema,
  queueNoteSchema,
  queueOverrideSchema,
  shiftHandoverSchema,
  updateDoctorRoomSchema,
  walkInSchema,
} from '@clinicq/shared';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { requireRole } from '../../middleware/requireRole.js';
import { clientIp, rateLimit } from '../../middleware/rateLimit.js';
import { validate } from '../../middleware/validate.js';
import * as controller from './controller.js';

export const queueRouter = Router();
export const walkInsRouter = Router();
export const boardRouter = Router();

const doctorIdParam = z.object({ id: z.string().uuid() });
const doctorQuerySchema = z.object({ doctorId: z.string().uuid() });
const appointmentIdParam = z.object({ appointmentId: z.string().uuid() });
const slugParam = z.object({ clinicSlug: z.string().min(2).max(120) });

const publicBoardLimit = rateLimit({
  prefix: 'public-board',
  windowSeconds: 60,
  maxRequests: 180,
  keyGenerator: (req) => clientIp(req),
});

const qrCheckInLimit = rateLimit({
  prefix: 'qr-checkin',
  windowSeconds: 60,
  maxRequests: 60,
  keyGenerator: (req) => req.user?.sub ?? clientIp(req),
});

queueRouter.get(
  '/mine',
  requireAuth,
  requireRole('patient'),
  validate({ query: queueMineQuerySchema }),
  controller.getQueueMineHandler,
);

queueRouter.get(
  '/doctor/:id/today',
  requireAuth,
  requireRole('doctor', 'receptionist', 'admin'),
  validate({ params: doctorIdParam }),
  controller.getDoctorTodayQueueHandler,
);

queueRouter.post(
  '/:appointmentId/check-in',
  requireAuth,
  requireRole('receptionist', 'admin'),
  validate({ params: appointmentIdParam }),
  controller.checkInHandler,
);

queueRouter.post(
  '/doctor/:id/call-next',
  requireAuth,
  requireRole('doctor'),
  validate({ params: doctorIdParam }),
  controller.callNextHandler,
);

queueRouter.post(
  '/:appointmentId/complete',
  requireAuth,
  requireRole('doctor'),
  validate({ params: appointmentIdParam }),
  controller.completeHandler,
);

queueRouter.post(
  '/:appointmentId/no-show',
  requireAuth,
  requireRole('doctor', 'receptionist', 'admin'),
  validate({ params: appointmentIdParam }),
  controller.noShowHandler,
);

queueRouter.post(
  '/doctor/:id/pause',
  requireAuth,
  requireRole('doctor', 'receptionist', 'admin'),
  validate({ params: doctorIdParam, body: pauseQueueSchema }),
  controller.pauseQueueHandler,
);

queueRouter.post(
  '/doctor/:id/resume',
  requireAuth,
  requireRole('doctor', 'receptionist', 'admin'),
  validate({ params: doctorIdParam }),
  controller.resumeQueueHandler,
);

queueRouter.post(
  '/inspect-by-code',
  requireAuth,
  requireRole('receptionist', 'admin', 'doctor'),
  qrCheckInLimit,
  validate({ body: qrCheckInSchema }),
  controller.inspectByCodeHandler,
);

queueRouter.post(
  '/check-in-by-code',
  requireAuth,
  requireRole('receptionist', 'admin'),
  qrCheckInLimit,
  validate({ body: qrCheckInSchema }),
  controller.checkInByCodeHandler,
);

queueRouter.post(
  '/:appointmentId/override',
  requireAuth,
  requireRole('receptionist', 'admin', 'doctor'),
  requirePermission('canOverrideQueue'),
  validate({ params: appointmentIdParam, body: queueOverrideSchema }),
  controller.overrideQueueHandler,
);

queueRouter.patch(
  '/:appointmentId/note',
  requireAuth,
  requireRole('doctor', 'receptionist', 'admin'),
  validate({ params: appointmentIdParam, body: queueNoteSchema }),
  controller.updateQueueNoteHandler,
);

queueRouter.patch(
  '/doctor/:id/room',
  requireAuth,
  requireRole('doctor', 'receptionist', 'admin'),
  validate({ params: doctorIdParam, body: updateDoctorRoomSchema }),
  controller.updateRoomLabelHandler,
);

queueRouter.get(
  '/handover',
  requireAuth,
  requireRole('doctor', 'receptionist', 'admin'),
  controller.listShiftHandoversHandler,
);

queueRouter.post(
  '/handover',
  requireAuth,
  requireRole('doctor', 'receptionist', 'admin'),
  validate({ body: shiftHandoverSchema }),
  controller.createShiftHandoverHandler,
);

queueRouter.patch(
  '/doctor/:id/policy',
  requireAuth,
  requireRole('admin'),
  validate({ params: doctorIdParam, body: fairnessPolicyUpdateSchema }),
  controller.updateFairnessPolicyHandler,
);

queueRouter.get(
  '/doctor/:id/timeline',
  requireAuth,
  requireRole('doctor', 'receptionist', 'admin'),
  validate({ params: doctorIdParam }),
  controller.getTimelineHandler,
);

walkInsRouter.get(
  '/preview',
  requireAuth,
  requireRole('receptionist', 'admin'),
  validate({ query: doctorQuerySchema }),
  controller.walkInPreviewHandler,
);

walkInsRouter.post(
  '/',
  requireAuth,
  requireRole('receptionist', 'admin'),
  validate({ body: walkInSchema }),
  controller.walkInHandler,
);

boardRouter.get(
  '/:clinicSlug',
  publicBoardLimit,
  validate({ params: slugParam }),
  controller.publicBoardHandler,
);
