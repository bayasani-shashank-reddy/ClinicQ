import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { joinWaitlistSchema, type JoinWaitlistInput } from '@clinicq/shared';
import { requireAuth } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validate } from '../../middleware/validate.js';
import * as waitlistService from './service.js';

export const waitlistRouter = Router();

const waitlistIdParam = z.object({ id: z.string().uuid() });

waitlistRouter.post(
  '/',
  requireAuth,
  requireRole('patient'),
  validate({ body: joinWaitlistSchema }),
  async (req: Request, res: Response): Promise<void> => {
    const entry = await waitlistService.joinWaitlist(req.user!.sub, req.body as JoinWaitlistInput);
    res.status(201).json({ entry });
  },
);

waitlistRouter.get(
  '/mine',
  requireAuth,
  requireRole('patient'),
  async (req: Request, res: Response): Promise<void> => {
    const entries = await waitlistService.listMyWaitlist(req.user!.sub);
    res.status(200).json({ entries });
  },
);

waitlistRouter.post(
  '/:id/accept',
  requireAuth,
  requireRole('patient'),
  validate({ params: waitlistIdParam }),
  async (req: Request, res: Response): Promise<void> => {
    const result = await waitlistService.acceptWaitlistOffer(req.user!.sub, String(req.params.id));
    res.status(201).json(result);
  },
);

waitlistRouter.post(
  '/:id/decline',
  requireAuth,
  requireRole('patient'),
  validate({ params: waitlistIdParam }),
  async (req: Request, res: Response): Promise<void> => {
    const entry = await waitlistService.declineWaitlistOffer(req.user!.sub, String(req.params.id));
    res.status(200).json({ entry });
  },
);

waitlistRouter.delete(
  '/:id',
  requireAuth,
  requireRole('patient'),
  validate({ params: waitlistIdParam }),
  async (req: Request, res: Response): Promise<void> => {
    const entry = await waitlistService.cancelWaitlistEntry(req.user!.sub, String(req.params.id));
    res.status(200).json({ entry });
  },
);
