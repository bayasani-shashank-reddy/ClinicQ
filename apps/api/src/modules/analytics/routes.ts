import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validate } from '../../middleware/validate.js';
import * as analyticsService from './service.js';

export const analyticsRouter = Router();

const analyticsQuery = z.object({
  days: z.coerce.number().int().min(1).max(90).default(30),
});

analyticsRouter.get(
  '/clinic',
  requireAuth,
  requireRole('admin', 'doctor'),
  validate({ query: analyticsQuery }),
  async (req: Request, res: Response): Promise<void> => {
    const query = (req.validatedQuery ?? { days: 30 }) as { days: number };
    const report = await analyticsService.getClinicAnalytics(req.user!.clinicId!, query.days);
    res.status(200).json(report);
  },
);

analyticsRouter.get(
  '/clinic/export',
  requireAuth,
  requireRole('admin', 'doctor', 'receptionist'),
  requirePermission('canExportAnalytics'),
  validate({ query: analyticsQuery }),
  async (req: Request, res: Response): Promise<void> => {
    const query = (req.validatedQuery ?? { days: 30 }) as { days: number };
    const report = await analyticsService.getClinicAnalytics(req.user!.clinicId!, query.days);
    const csv = analyticsService.formatAnalyticsAsCsv(report);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="clinicq-analytics.csv"');
    res.status(200).send(csv);
  },
);
