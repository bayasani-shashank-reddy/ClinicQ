import { Router } from 'express';
import { z } from 'zod';
import {
  otpRequestSchema,
  otpVerifySchema,
  staffLoginSchema,
  updatePatientPreferencesSchema,
} from '@clinicq/shared';
import { env } from '../../config/env.js';
import { requireAuth } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { clientIp, rateLimit } from '../../middleware/rateLimit.js';
import { validate } from '../../middleware/validate.js';
import * as controller from './controller.js';

export const authRouter = Router();

authRouter.get('/demo-config', (_req, res) => {
  res.status(200).json({ demoMode: Boolean(env.DEMO_MODE && env.DEMO_PATIENT_CODE) });
});

const otpPhoneRateLimit = rateLimit({
  prefix: 'otp-phone',
  windowSeconds: 900,
  maxRequests: 5,
  keyGenerator: (req) => String((req.body as { phone?: string })?.phone ?? 'unknown'),
  message: 'Too many OTP requests for this phone number',
  inMemoryFallbackWhenRedisDown: true,
});

const otpVerifyPhoneRateLimit = rateLimit({
  prefix: 'otp-verify-phone',
  windowSeconds: 900,
  maxRequests: 15,
  keyGenerator: (req) => String((req.body as { phone?: string })?.phone ?? 'unknown'),
  message: 'Too many OTP verification attempts for this phone number',
  inMemoryFallbackWhenRedisDown: true,
});

const otpIpRateLimit = rateLimit({
  prefix: 'otp-ip',
  windowSeconds: 900,
  maxRequests: 20,
  keyGenerator: (req) => clientIp(req),
  message: 'Too many OTP requests from this IP address',
  inMemoryFallbackWhenRedisDown: true,
});

const loginIpRateLimit = rateLimit({
  prefix: 'staff-login',
  windowSeconds: 900,
  maxRequests: 20,
  keyGenerator: (req) => clientIp(req),
  inMemoryFallbackWhenRedisDown: true,
});

const loginEmailRateLimit = rateLimit({
  prefix: 'staff-email',
  windowSeconds: 900,
  maxRequests: 10,
  keyGenerator: (req) =>
    String((req.body as { email?: string })?.email ?? 'unknown')
      .trim()
      .toLowerCase(),
  message: 'Too many login attempts for this account, please try again later',
  inMemoryFallbackWhenRedisDown: true,
});

authRouter.post(
  '/otp/request',
  otpIpRateLimit,
  validate({ body: otpRequestSchema }),
  otpPhoneRateLimit,
  controller.requestOtpHandler,
);

authRouter.post(
  '/otp/verify',
  otpIpRateLimit,
  validate({ body: otpVerifySchema }),
  otpVerifyPhoneRateLimit,
  controller.verifyOtpHandler,
);

authRouter.post(
  '/login',
  loginIpRateLimit,
  validate({ body: staffLoginSchema }),
  loginEmailRateLimit,
  controller.staffLoginHandler,
);

authRouter.post('/refresh', controller.refreshHandler);
authRouter.post('/logout', controller.logoutHandler);
authRouter.get('/me', requireAuth, controller.meHandler);
authRouter.patch(
  '/me',
  requireAuth,
  validate({ body: updatePatientPreferencesSchema }),
  controller.updateMeHandler,
);
authRouter.patch(
  '/me/preferences',
  requireAuth,
  validate({ body: updatePatientPreferencesSchema }),
  controller.updateMeHandler,
);
authRouter.get('/me/export', requireAuth, requireRole('patient'), controller.exportMeHandler);
authRouter.delete('/me', requireAuth, requireRole('patient'), controller.deleteMeHandler);
authRouter.get('/sessions', requireAuth, controller.listSessionsHandler);
authRouter.delete(
  '/sessions/:id',
  requireAuth,
  validate({ params: z.object({ id: z.string().uuid() }) }),
  controller.revokeSessionHandler,
);
