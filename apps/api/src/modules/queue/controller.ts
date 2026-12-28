import type { Request, Response } from 'express';
import type {
  FairnessPolicy,
  PauseQueueInput,
  QueueMineQueryInput,
  QueueOverrideInput,
  ShiftHandoverInput,
  UpdateDoctorRoomInput,
  WalkInInput,
} from '@clinicq/shared';
import * as queueService from './service.js';

export async function getQueueMineHandler(req: Request, res: Response): Promise<void> {
  const query = (req.validatedQuery ?? {}) as QueueMineQueryInput;
  const snapshot = await queueService.getPatientQueueSnapshot(req.user!.sub, query.appointmentId);
  res.status(200).json(snapshot);
}

export async function getDoctorTodayQueueHandler(req: Request, res: Response): Promise<void> {
  const data = await queueService.getDoctorTodayQueue(
    req.user!.clinicId!,
    String(req.params.id),
    req.user!.sub,
    req.user!.role,
  );
  res.status(200).json(data);
}

export async function checkInHandler(req: Request, res: Response): Promise<void> {
  const appointment = await queueService.checkInAppointment(
    req.user!.clinicId!,
    req.user!.sub,
    String(req.params.appointmentId),
  );
  res.status(200).json({ appointment });
}

export async function callNextHandler(req: Request, res: Response): Promise<void> {
  const appointment = await queueService.callNextPatient(
    req.user!.clinicId!,
    req.user!.sub,
    String(req.params.id),
    req.user!.role,
  );
  res.status(200).json({ appointment });
}

export async function completeHandler(req: Request, res: Response): Promise<void> {
  const appointment = await queueService.completeAppointment(
    req.user!.clinicId!,
    req.user!.sub,
    String(req.params.appointmentId),
    req.user!.role,
  );
  res.status(200).json({ appointment });
}

export async function noShowHandler(req: Request, res: Response): Promise<void> {
  const appointment = await queueService.markNoShow(
    req.user!.clinicId!,
    req.user!.sub,
    String(req.params.appointmentId),
    req.user!.role,
  );
  res.status(200).json({ appointment });
}

export async function pauseQueueHandler(req: Request, res: Response): Promise<void> {
  const body = (req.body ?? {}) as PauseQueueInput;
  const result = await queueService.pauseDoctorQueue(
    req.user!.clinicId!,
    req.user!.sub,
    String(req.params.id),
    body,
    req.user!.role,
  );
  res.status(200).json(result);
}

export async function resumeQueueHandler(req: Request, res: Response): Promise<void> {
  const result = await queueService.resumeDoctorQueue(
    req.user!.clinicId!,
    req.user!.sub,
    String(req.params.id),
    req.user!.role,
  );
  res.status(200).json(result);
}

export async function walkInPreviewHandler(req: Request, res: Response): Promise<void> {
  const query = req.validatedQuery as { doctorId: string };
  const preview = await queueService.previewWalkInSlot(req.user!.clinicId!, query.doctorId);
  res.status(200).json(preview);
}

export async function walkInHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as WalkInInput;
  const result = await queueService.addWalkInPatient(req.user!.clinicId!, req.user!.sub, body);
  res.status(201).json(result);
}

export async function publicBoardHandler(req: Request, res: Response): Promise<void> {
  const board = await queueService.getPublicWaitingBoard(String(req.params.clinicSlug));
  res.status(200).json(board);
}

export async function inspectByCodeHandler(req: Request, res: Response): Promise<void> {
  const { code } = req.body as { code: string };
  const appointment = await queueService.inspectByQrOrRef(
    { sub: req.user!.sub, role: req.user!.role, clinicId: req.user!.clinicId! },
    code,
  );
  res.status(200).json({ appointment });
}

export async function checkInByCodeHandler(req: Request, res: Response): Promise<void> {
  const { code } = req.body as { code: string };
  const appointment = await queueService.checkInByQrOrRef(req.user!.clinicId!, req.user!.sub, code);
  res.status(200).json({ appointment });
}

export async function overrideQueueHandler(req: Request, res: Response): Promise<void> {
  const appointment = await queueService.overrideQueuePriority(
    req.user!.clinicId!,
    req.user!.sub,
    String(req.params.appointmentId),
    req.body as QueueOverrideInput,
  );
  res.status(200).json({ appointment });
}

export async function updateQueueNoteHandler(req: Request, res: Response): Promise<void> {
  const { adminNote } = req.body as { adminNote: string };
  const appointment = await queueService.updateQueueNote(
    req.user!.clinicId!,
    req.user!.sub,
    String(req.params.appointmentId),
    adminNote,
    req.user!.role,
  );
  res.status(200).json({ appointment });
}

export async function updateFairnessPolicyHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as { gracePeriodMinutes?: number; fairnessPolicy?: FairnessPolicy };
  const result = await queueService.updateDoctorDayFairnessPolicy(
    req.user!.clinicId!,
    req.user!.sub,
    String(req.params.id),
    body,
  );
  res.status(200).json(result);
}

export async function getTimelineHandler(req: Request, res: Response): Promise<void> {
  const result = await queueService.getDoctorDayTimeline(
    req.user!.clinicId!,
    String(req.params.id),
    req.user!.sub,
    req.user!.role,
  );
  res.status(200).json(result);
}

export async function updateRoomLabelHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as UpdateDoctorRoomInput;
  const result = await queueService.updateDoctorDayRoomLabel(
    req.user!.clinicId!,
    req.user!.sub,
    req.user!.role,
    String(req.params.id),
    body.roomLabel,
  );
  res.status(200).json(result);
}

export async function listShiftHandoversHandler(req: Request, res: Response): Promise<void> {
  const handovers = await queueService.listShiftHandovers(req.user!.clinicId!);
  res.status(200).json({ handovers });
}

export async function createShiftHandoverHandler(req: Request, res: Response): Promise<void> {
  const body = req.body as ShiftHandoverInput;
  const handover = await queueService.createShiftHandover(req.user!.clinicId!, req.user!.sub, body);
  res.status(201).json({ handover });
}
