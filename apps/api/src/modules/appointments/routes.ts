import { Router } from 'express';
import {
  cancelAppointmentSchema,
  createAppointmentSchema,
  rescheduleAppointmentSchema,
  slotHoldSchema,
} from '@clinicq/shared';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { validate } from '../../middleware/validate.js';
import * as controller from './controller.js';

export const slotHoldsRouter = Router();
export const appointmentsRouter = Router();

const appointmentIdParam = z.object({ id: z.string().uuid() });

const bookingRateLimit = rateLimit({
  prefix: 'booking',
  windowSeconds: 60,
  maxRequests: 30,
  keyGenerator: (req) => req.user?.sub ?? 'anonymous',
});

slotHoldsRouter.post(
  '/hold',
  requireAuth,
  requireRole('patient'),
  validate({ body: slotHoldSchema }),
  controller.holdSlotHandler,
);

slotHoldsRouter.delete(
  '/hold',
  requireAuth,
  requireRole('patient'),
  validate({ body: slotHoldSchema }),
  controller.releaseSlotHoldHandler,
);

appointmentsRouter.post(
  '/',
  requireAuth,
  requireRole('patient'),
  bookingRateLimit,
  validate({ body: createAppointmentSchema }),
  controller.createAppointmentHandler,
);

appointmentsRouter.get(
  '/mine',
  requireAuth,
  requireRole('patient'),
  controller.listMyAppointmentsHandler,
);

const publicReceiptRateLimit = rateLimit({
  prefix: 'public-receipt',
  windowSeconds: 60,
  maxRequests: 60,
  keyGenerator: (req) => req.ip ?? 'anonymous',
});

appointmentsRouter.post(
  '/receipt',
  publicReceiptRateLimit,
  validate({ body: z.object({ token: z.string().trim().min(4).max(1024) }) }),
  controller.getPublicReceiptHandler,
);

appointmentsRouter.get(
  '/lookup',
  requireAuth,
  bookingRateLimit,
  validate({ query: z.object({ ref: z.string().min(4).max(32) }) }),
  controller.lookupAppointmentHandler,
);

appointmentsRouter.get(
  '/:id/pass',
  requireAuth,
  validate({ params: appointmentIdParam }),
  controller.getAppointmentPassHandler,
);

appointmentsRouter.patch(
  '/:id/cancel',
  requireAuth,
  requireRole('patient', 'receptionist', 'admin'),
  validate({ params: appointmentIdParam, body: cancelAppointmentSchema }),
  controller.cancelAppointmentHandler,
);

appointmentsRouter.patch(
  '/:id/reschedule',
  requireAuth,
  requireRole('patient', 'receptionist', 'admin'),
  validate({ params: appointmentIdParam, body: rescheduleAppointmentSchema }),
  controller.rescheduleAppointmentHandler,
);
