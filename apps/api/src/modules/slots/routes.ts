import { Router } from 'express';
import { dateQuerySchema } from '@clinicq/shared';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { optionalAuth } from '../../middleware/auth.js';
import { clientIp, rateLimit } from '../../middleware/rateLimit.js';
import { validate } from '../../middleware/validate.js';
import * as controller from './controller.js';

export const slotsBrowseRouter = Router();

const doctorIdParam = z.object({ id: z.string().uuid() });

const publicSlotsLimit = rateLimit({
  prefix: 'public-slots',
  windowSeconds: 60,
  maxRequests: env.PUBLIC_RATE_LIMIT_MAX,
  keyGenerator: (req) => clientIp(req),
});

slotsBrowseRouter.get(
  '/:id/slots',
  publicSlotsLimit,
  optionalAuth,
  validate({ params: doctorIdParam, query: dateQuerySchema }),
  controller.getDoctorSlotsHandler,
);
