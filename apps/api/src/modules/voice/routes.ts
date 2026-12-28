import { Router, type Request, type Response } from 'express';
import { voiceResolveRequestSchema, type VoiceResolveRequest } from '@clinicq/shared';
import { env } from '../../config/env.js';
import { optionalAuth } from '../../middleware/auth.js';
import { clientIp, rateLimit } from '../../middleware/rateLimit.js';
import { validate } from '../../middleware/validate.js';
import { resolveVoiceRequest } from './service.js';

export const voiceRouter = Router();

const voiceRateLimit = rateLimit({
  prefix: 'voice-resolve',
  windowSeconds: 60,
  maxRequests: Math.min(env.PUBLIC_RATE_LIMIT_MAX, 120),
  keyGenerator: (req) => req.user?.sub ?? clientIp(req),
});

voiceRouter.post(
  '/resolve',
  optionalAuth,
  voiceRateLimit,
  validate({ body: voiceResolveRequestSchema }),
  async (req: Request, res: Response): Promise<void> => {
    const body = req.body as VoiceResolveRequest;
    // Privacy guarantee: never log raw voice transcripts or store audio
    const result = await resolveVoiceRequest(body, req.user);
    res.status(200).json(result);
  },
);
