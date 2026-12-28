import type { Request, Response } from 'express';
import type { DateQueryInput } from '@clinicq/shared';
import * as slotsService from './service.js';

export async function getDoctorSlotsHandler(req: Request, res: Response): Promise<void> {
  const query = req.validatedQuery as DateQueryInput;
  const result = await slotsService.getPublicDoctorSlots(
    String(req.params.id),
    query.date,
    req.user?.sub,
  );
  res.status(200).json(result);
}
