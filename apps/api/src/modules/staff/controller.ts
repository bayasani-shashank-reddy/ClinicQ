import type { Request, Response } from 'express';
import type { CreateStaffMemberInput, UpdateStaffMemberInput } from '@clinicq/shared';
import * as staffService from './service.js';

export async function listStaffHandler(req: Request, res: Response): Promise<void> {
  const staff = await staffService.listStaffForClinic(req.user!.clinicId!);
  res.status(200).json({ staff });
}

export async function createStaffHandler(req: Request, res: Response): Promise<void> {
  const staff = await staffService.createStaffMemberForClinic(
    req.user!.clinicId!,
    req.user!.sub,
    req.body as CreateStaffMemberInput,
  );
  res.status(201).json({ staff });
}

export async function updateStaffHandler(req: Request, res: Response): Promise<void> {
  const staff = await staffService.updateStaffMemberForClinic(
    req.user!.clinicId!,
    req.user!.sub,
    String(req.params.id),
    req.body as UpdateStaffMemberInput,
  );
  res.status(200).json({ staff });
}
