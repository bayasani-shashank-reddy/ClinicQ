import type { Request, Response } from 'express';
import type {
  BulkClosureInput,
  CreateDoctorInput,
  ReassignDoctorInput,
  UpdateDoctorInput,
} from '@clinicq/shared';
import * as doctorsService from './service.js';

export async function listDoctorsHandler(req: Request, res: Response): Promise<void> {
  const doctors = await doctorsService.listDoctorsForClinic(req.user!.clinicId!);
  res.status(200).json({ doctors });
}

export async function createDoctorHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as CreateDoctorInput;
  const doctor = await doctorsService.createDoctorForClinic(
    req.user!.clinicId!,
    req.user!.sub,
    body,
  );
  res.status(201).json({ doctor });
}

export async function updateDoctorHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as UpdateDoctorInput;
  const doctor = await doctorsService.updateDoctorForClinic(
    req.user!.clinicId!,
    req.user!.sub,
    String(req.params.id),
    body,
  );
  res.status(200).json({ doctor });
}

export async function deleteDoctorHandler(req: Request, res: Response): Promise<void> {
  const result = await doctorsService.deleteDoctorForClinic(
    req.user!.clinicId!,
    req.user!.sub,
    String(req.params.id),
  );
  res.status(200).json(result);
}

export async function reassignDoctorHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as ReassignDoctorInput;
  const result = await doctorsService.reassignDoctorAppointments(
    req.user!.clinicId!,
    req.user!.sub,
    String(req.params.id),
    body,
  );
  res.status(200).json(result);
}

export async function bulkClosureHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as BulkClosureInput;
  const result = await doctorsService.applyBulkHolidayClosure(
    req.user!.clinicId!,
    req.user!.sub,
    body,
  );
  res.status(200).json(result);
}
