import type { Request, Response } from 'express';
import type { CreateClinicOnboardingInput, UpdateClinicProfileInput } from '@clinicq/shared';
import * as clinicsService from './service.js';

export async function listClinicsHandler(_req: Request, res: Response): Promise<void> {
  const clinics = await clinicsService.listClinics();
  res.status(200).json({ clinics });
}

export async function listClinicDoctorsHandler(req: Request, res: Response): Promise<void> {
  const result = await clinicsService.listClinicDoctors(String(req.params.id));
  res.status(200).json(result);
}

export async function getMyClinicHandler(req: Request, res: Response): Promise<void> {
  const clinic = await clinicsService.getMyClinicProfile(req.user!.clinicId!);
  res.status(200).json({ clinic });
}

export async function updateMyClinicHandler(req: Request, res: Response): Promise<void> {
  const clinic = await clinicsService.updateMyClinicProfile(
    req.user!.clinicId!,
    req.user!.sub,
    req.body as UpdateClinicProfileInput,
  );
  res.status(200).json({ clinic });
}

export async function onboardClinicHandler(req: Request, res: Response): Promise<void> {
  const result = await clinicsService.onboardClinic(req.body as CreateClinicOnboardingInput);
  res.status(201).json(result);
}
