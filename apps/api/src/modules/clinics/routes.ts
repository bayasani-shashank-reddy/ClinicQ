import { Router } from 'express';
import { createClinicOnboardingSchema, updateClinicProfileSchema } from '@clinicq/shared';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { requireAuth } from '../../middleware/auth.js';
import { clientIp, rateLimit } from '../../middleware/rateLimit.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validate } from '../../middleware/validate.js';
import * as controller from './controller.js';

export const clinicsRouter = Router();

const publicBrowseLimit = rateLimit({
  prefix: 'public-browse',
  windowSeconds: 60,
  maxRequests: env.PUBLIC_RATE_LIMIT_MAX,
  keyGenerator: (req) => clientIp(req),
});

const onboardLimit = rateLimit({
  prefix: 'clinic-onboard',
  windowSeconds: 3600,
  maxRequests: 20,
  keyGenerator: (req) => clientIp(req),
});

const uuidParamSchema = z.object({ id: z.string().uuid() });

clinicsRouter.get('/', publicBrowseLimit, controller.listClinicsHandler);
clinicsRouter.post(
  '/',
  onboardLimit,
  validate({ body: createClinicOnboardingSchema }),
  controller.onboardClinicHandler,
);
clinicsRouter.get(
  '/me',
  requireAuth,
  requireRole('admin', 'receptionist', 'doctor'),
  controller.getMyClinicHandler,
);
clinicsRouter.patch(
  '/me',
  requireAuth,
  requireRole('admin'),
  validate({ body: updateClinicProfileSchema }),
  controller.updateMyClinicHandler,
);
clinicsRouter.get(
  '/:id/doctors',
  publicBrowseLimit,
  validate({ params: uuidParamSchema }),
  controller.listClinicDoctorsHandler,
);
