import type { Request, Response } from 'express';
import type { CreateExceptionInput, LeaveApprovalInput, PutScheduleInput } from '@clinicq/shared';
import * as schedulesService from './service.js';

export async function getScheduleHandler(req: Request, res: Response): Promise<void> {
  const result = await schedulesService.getDoctorSchedule(
    req.user!.clinicId!,
    String(req.params.id),
    req.user!.sub,
    req.user!.role,
  );
  res.status(200).json(result);
}

export async function putScheduleHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as PutScheduleInput;
  const result = await schedulesService.replaceDoctorSchedule(
    req.user!.clinicId!,
    req.user!.sub,
    String(req.params.id),
    body,
  );
  res.status(200).json(result);
}

export async function saveScheduleDraftHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as PutScheduleInput;
  const result = await schedulesService.saveDoctorScheduleDraft(
    req.user!.clinicId!,
    req.user!.sub,
    String(req.params.id),
    body,
  );
  res.status(200).json(result);
}

export async function publishScheduleDraftHandler(req: Request, res: Response): Promise<void> {
  const result = await schedulesService.publishDoctorScheduleDraft(
    req.user!.clinicId!,
    req.user!.sub,
    String(req.params.id),
  );
  res.status(200).json(result);
}

export async function createExceptionHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as CreateExceptionInput;
  const exception = await schedulesService.upsertScheduleException(
    req.user!.clinicId!,
    req.user!.sub,
    req.user!.role,
    String(req.params.id),
    body,
  );
  res.status(201).json({ exception });
}

export async function approveExceptionHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as LeaveApprovalInput;
  const exception = await schedulesService.updateScheduleExceptionApproval(
    req.user!.clinicId!,
    req.user!.sub,
    String(req.params.id),
    String(req.params.exceptionId),
    body,
  );
  res.status(200).json({ exception });
}

export async function deleteExceptionHandler(req: Request, res: Response): Promise<void> {
  const result = await schedulesService.deleteScheduleException(
    req.user!.clinicId!,
    req.user!.sub,
    String(req.params.id),
    String(req.params.exceptionId),
  );
  res.status(200).json(result);
}
