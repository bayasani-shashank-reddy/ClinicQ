import type { Request, Response } from 'express';
import type {
  CancelAppointmentInput,
  CreateAppointmentInput,
  RescheduleAppointmentInput,
  SlotHoldInput,
} from '@clinicq/shared';
import { AppError } from '../../utils/AppError.js';
import * as appointmentsService from './service.js';

export async function holdSlotHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as SlotHoldInput;
  const result = await appointmentsService.holdSlot(req.user!.sub, body);
  res.status(200).json(result);
}

export async function releaseSlotHoldHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as SlotHoldInput;
  const result = await appointmentsService.releaseSlotHold(req.user!.sub, body);
  res.status(200).json(result);
}

export async function createAppointmentHandler(req: Request, res: Response): Promise<void> {
  const idempotencyKey = req.header('idempotency-key')?.trim();
  if (!idempotencyKey || idempotencyKey.length > 128) {
    throw new AppError(
      400,
      'MISSING_IDEMPOTENCY_KEY',
      'A valid Idempotency-Key header (1-128 chars) is required',
    );
  }

  const body = req.body as CreateAppointmentInput;
  const { appointment, idempotentReplay } = await appointmentsService.bookAppointment(
    req.user!.sub,
    idempotencyKey,
    body,
  );
  res.status(idempotentReplay ? 200 : 201).json({ appointment, idempotentReplay });
}

export async function listMyAppointmentsHandler(req: Request, res: Response): Promise<void> {
  const result = await appointmentsService.listPatientAppointments(req.user!.sub);
  res.status(200).json(result);
}

export async function cancelAppointmentHandler(req: Request, res: Response): Promise<void> {
  const body = (req.body ?? {}) as CancelAppointmentInput;
  const appointment = await appointmentsService.cancelAppointment(
    req.user!,
    String(req.params.id),
    body.reason,
  );
  res.status(200).json({ appointment });
}

export async function rescheduleAppointmentHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as RescheduleAppointmentInput;
  const result = await appointmentsService.rescheduleAppointment(
    req.user!,
    String(req.params.id),
    body,
  );
  res.status(200).json(result);
}

export async function getAppointmentPassHandler(req: Request, res: Response): Promise<void> {
  const pass = await appointmentsService.getAppointmentPass(req.user!, String(req.params.id));
  res.status(200).json(pass);
}

export async function getPublicReceiptHandler(req: Request, res: Response): Promise<void> {
  const { token } = req.body as { token: string };
  const receipt = await appointmentsService.getPublicAppointmentReceipt(token);
  res.status(200).json({ receipt });
}

export async function lookupAppointmentHandler(req: Request, res: Response): Promise<void> {
  const ref = String((req.query as { ref?: string }).ref ?? '');
  const appointment = await appointmentsService.lookupAppointmentByRef(req.user!, ref);
  res.status(200).json({ appointment });
}
