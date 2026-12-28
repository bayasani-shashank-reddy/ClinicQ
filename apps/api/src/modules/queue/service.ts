import crypto from 'node:crypto';
import {
  canTransition,
  isArrivalPastGracePeriod,
  selectNextPatient,
  sortCheckedInForFairness,
  type AppointmentSource,
  type AppointmentStatus,
  type FairnessPolicy,
  type PauseQueueInput,
  type QueueOverrideInput,
  type Role,
  type ShiftHandoverInput,
  type WalkInInput,
} from '@clinicq/shared';
import { prisma } from '../../config/db.js';
import { logger } from '../../config/logger.js';
import { getSocketServer } from '../../realtime/socket.js';
import { appointmentRoom, boardRoom, doctorDayRoom } from '../../realtime/rooms.js';
import { AppError, isPrismaUniqueViolation } from '../../utils/AppError.js';
import { recordAuditLog } from '../../utils/audit.js';
import { withSerializableRetry } from '../../utils/dbRetry.js';
import { formatVisitDateInTimezone, fromDbDate, toDbDate } from '../../utils/timezone.js';
import { estimateWaitTime, type WaitEstimateRange } from '../../utils/waitTime.js';
import { extractQrToken, generateAppointmentRefCode, verifyQrPassToken } from '../appointments/qr.js';
import { invalidateClinicDoctorsCache } from '../clinics/service.js';
import {
  createOutboxNotificationsTx,
  dispatchOutboxItems,
  triggerDelayNotices,
  triggerTurnNearNotification,
} from '../notifications/service.js';
import { generateSlots } from '../slots/service.js';
import { allocateNextToken, recordQueueEvent } from './tokenAllocator.js';

export interface PatientQueueSnapshot {
  appointmentId: string;
  doctorId: string;
  doctorName: string;
  roomLabel: string | null;
  clinicName: string;
  visitDate: string;
  slotStart: string;
  status: AppointmentStatus;
  yourToken: number;
  nowServingToken: number;
  patientsAhead: number;
  queueStatus: 'open' | 'paused' | 'closed';
  delayNote: string | null;
  eventSeq: number;
  waitEstimate: WaitEstimateRange;
}

async function getRecentConsultDurations(doctorId: string): Promise<number[]> {
  const completed = await prisma.appointment.findMany({
    where: {
      doctorId,
      status: 'completed',
      consultStartedAt: { not: null },
      consultEndedAt: { not: null },
    },
    orderBy: { consultEndedAt: 'desc' },
    take: 20,
    select: { consultStartedAt: true, consultEndedAt: true },
  });

  return completed
    .map((a) => (a.consultEndedAt!.getTime() - a.consultStartedAt!.getTime()) / 60_000)
    .filter((m) => Number.isFinite(m) && m > 0);
}

function computeActivePauseRemainingMin(
  doctorDay?: {
    queueStatus: 'open' | 'paused' | 'closed';
    pauseStartedAt: Date | null;
    pauseDurationMinutes: number | null;
  } | null,
): number {
  if (!doctorDay || doctorDay.queueStatus !== 'paused') {
    return 0;
  }
  const planned = doctorDay.pauseDurationMinutes ?? 10;
  if (!doctorDay.pauseStartedAt) {
    return planned;
  }
  const elapsedMin = Math.max(0, (Date.now() - doctorDay.pauseStartedAt.getTime()) / 60_000);
  return Math.max(0, Math.round(planned - elapsedMin));
}

function computeQueueMetricsForDay(
  appointments: Array<{
    id: string;
    tokenNo: number;
    status: AppointmentStatus;
    slotStart: Date;
    checkedInAt: Date | null;
    consultStartedAt: Date | null;
    source: AppointmentSource;
    queuePriority: number;
    isLateArrival: boolean;
  }>,
  fallbackAvgMinutes: number,
  recentDurations: number[],
  doctorDay?: {
    queueStatus: 'open' | 'paused' | 'closed';
    pauseStartedAt: Date | null;
    pauseDurationMinutes: number | null;
    fairnessPolicy: string;
  } | null,
) {
  const inConsultation = appointments.find((a) => a.status === 'in_consultation') ?? null;
  const currentElapsedMin = inConsultation?.consultStartedAt
    ? (Date.now() - inConsultation.consultStartedAt.getTime()) / 60_000
    : null;
  const activePauseRemainingMin = computeActivePauseRemainingMin(doctorDay);
  const policy = (doctorDay?.fairnessPolicy as FairnessPolicy | undefined) ?? 'scheduled_first';

  // Checked-in queue ordered via fairness policy; cancelled and no_show are excluded automatically.
  const checkedInOrdered = sortCheckedInForFairness(
    appointments.filter((a) => a.status === 'checked_in'),
    policy,
  );
  const checkedInIndexMap = new Map<string, number>(
    checkedInOrdered.map((item, index) => [item.id, index]),
  );

  const metricsById = new Map<string, { patientsAhead: number; waitEstimate: WaitEstimateRange }>();

  for (const appt of appointments) {
    let patientsAhead = 0;
    if (
      appt.status === 'in_consultation' ||
      appt.status === 'completed' ||
      appt.status === 'cancelled' ||
      appt.status === 'no_show'
    ) {
      patientsAhead = 0;
    } else if (appt.status === 'checked_in') {
      patientsAhead = checkedInIndexMap.get(appt.id) ?? 0;
    } else if (appt.status === 'booked') {
      const checkedInAhead = checkedInOrdered.length;
      const earlierBooked = appointments.filter(
        (b) => b.status === 'booked' && b.tokenNo < appt.tokenNo,
      ).length;
      patientsAhead = checkedInAhead + earlierBooked;
    }

    const waitEstimate = estimateWaitTime({
      patientsAhead,
      recentConsultDurationsMin: recentDurations,
      fallbackAvgMinutes,
      currentConsultElapsedMin: appt.status === 'in_consultation' ? null : currentElapsedMin,
      activePauseRemainingMin: appt.status === 'in_consultation' ? 0 : activePauseRemainingMin,
      useEmaAndQuantiles: recentDurations.length >= 5,
    });

    metricsById.set(appt.id, { patientsAhead, waitEstimate });
  }

  return metricsById;
}

/**
 * Computes fresh post-commit queue state and emits Socket.io events ONLY after DB commit.
 * Includes monotonic `eventSeq` for WebSocket replay protection & snapshot recovery.
 */
export async function broadcastDoctorDayUpdate(
  doctorId: string,
  visitDateStr: string,
): Promise<void> {
  const doctor = await prisma.doctor.findUnique({
    where: { id: doctorId },
    include: {
      user: { select: { name: true } },
      clinic: { select: { id: true, name: true, slug: true, timezone: true } },
    },
  });
  if (!doctor) return;

  const visitDate = toDbDate(visitDateStr);
  const [doctorDay, appointments, recentDurations] = await Promise.all([
    prisma.doctorDay.findUnique({ where: { doctorId_visitDate: { doctorId, visitDate } } }),
    prisma.appointment.findMany({
      where: { doctorId, visitDate },
      orderBy: [{ tokenNo: 'asc' }, { slotStart: 'asc' }],
      include: { patient: { select: { id: true, name: true, phone: true } } },
    }),
    getRecentConsultDurations(doctorId),
  ]);

  const nowServingToken = doctorDay?.nowServingToken ?? 0;
  const queueStatus = doctorDay?.queueStatus ?? 'open';
  const delayNote = doctorDay?.delayNote ?? null;
  const eventSeq = Number(doctorDay?.eventSeq ?? 0);

  const metricsById = computeQueueMetricsForDay(
    appointments,
    doctor.avgConsultMinutes,
    recentDurations,
    doctorDay,
  );

  for (const appt of appointments) {
    if (appt.status === 'checked_in' || appt.status === 'booked') {
      const m = metricsById.get(appt.id);
      if (m && m.patientsAhead <= 2) {
        await triggerTurnNearNotification(appt.id).catch((err) => {
          logger.warn(
            { err: err instanceof Error ? err.message : String(err), appointmentId: appt.id },
            'Failed to trigger turn_near notification',
          );
        });
      }
    }
  }

  const io = getSocketServer();
  if (!io) return;

  const staffPayload = formatStaffQueueResponse(
    { ...doctor, roomLabel: doctorDay?.roomLabel ?? doctor.roomLabel ?? null },
    visitDateStr,
    nowServingToken,
    queueStatus,
    delayNote,
    eventSeq,
    doctorDay?.fairnessPolicy ?? 'scheduled_first',
    doctorDay?.gracePeriodMinutes ?? 15,
    appointments,
    recentDurations,
  );

  io.to(doctorDayRoom(doctorId, visitDateStr)).emit('queue:updated', staffPayload);

  for (const appt of appointments) {
    const m = metricsById.get(appt.id);
    const personalPayload: PatientQueueSnapshot = {
      appointmentId: appt.id,
      doctorId: doctor.id,
      doctorName: doctor.user.name,
      roomLabel: doctorDay?.roomLabel ?? doctor.roomLabel ?? null,
      clinicName: doctor.clinic.name,
      visitDate: visitDateStr,
      slotStart: appt.slotStart.toISOString(),
      status: appt.status,
      yourToken: appt.tokenNo,
      nowServingToken,
      patientsAhead: m?.patientsAhead ?? 0,
      queueStatus,
      delayNote,
      eventSeq,
      waitEstimate: m?.waitEstimate ?? {
        minMinutes: 0,
        maxMinutes: 0,
        avgConsultMinutes: doctor.avgConsultMinutes,
      },
    };
    io.to(appointmentRoom(appt.id)).emit('token:updated', personalPayload);
  }

  const board = await getPublicWaitingBoard(doctor.clinic.slug);
  io.to(boardRoom(doctor.clinic.slug)).emit('board:updated', board);
}

function formatStaffQueueResponse(
  doctor: {
    id: string;
    avgConsultMinutes: number;
    slotMinutes: number;
    specialization: string;
    roomLabel?: string | null;
    user: { name: string };
  },
  visitDateStr: string,
  nowServingToken: number,
  queueStatus: 'open' | 'paused' | 'closed',
  delayNote: string | null,
  eventSeq: number,
  fairnessPolicy: string,
  gracePeriodMinutes: number,
  appointments: Array<{
    id: string;
    tokenNo: number;
    refCode: string | null;
    status: AppointmentStatus;
    source: AppointmentSource;
    slotStart: Date;
    slotEnd: Date;
    checkedInAt: Date | null;
    consultStartedAt: Date | null;
    consultEndedAt: Date | null;
    queuePriority: number;
    isLateArrival: boolean;
    adminNote: string | null;
    patient: { id: string; name: string; phone: string };
  }>,
  recentDurations: number[],
) {
  const avgConsultMinutes =
    recentDurations.length > 0
      ? Math.round((recentDurations.reduce((s, d) => s + d, 0) / recentDurations.length) * 10) / 10
      : doctor.avgConsultMinutes;

  const mapRow = (a: (typeof appointments)[number]) => ({
    id: a.id,
    tokenNo: a.tokenNo,
    refCode: a.refCode,
    status: a.status,
    source: a.source,
    slotStart: a.slotStart.toISOString(),
    slotEnd: a.slotEnd.toISOString(),
    checkedInAt: a.checkedInAt?.toISOString() ?? null,
    consultStartedAt: a.consultStartedAt?.toISOString() ?? null,
    consultEndedAt: a.consultEndedAt?.toISOString() ?? null,
    queuePriority: a.queuePriority,
    isLateArrival: a.isLateArrival,
    adminNote: a.adminNote,
    patientName: a.patient.name,
    patientPhone: a.patient.phone,
  });

  const inConsultation = appointments.find((a) => a.status === 'in_consultation') ?? null;
  const checkedIn = sortCheckedInForFairness(
    appointments.filter((a) => a.status === 'checked_in'),
    (fairnessPolicy as FairnessPolicy) || 'scheduled_first',
  );
  const next = checkedIn[0] ?? null;
  const waiting = [...checkedIn, ...appointments.filter((a) => a.status === 'booked')];
  const done = appointments.filter(
    (a) => a.status === 'completed' || a.status === 'no_show' || a.status === 'cancelled',
  );

  return {
    doctorId: doctor.id,
    doctorName: doctor.user.name,
    specialization: doctor.specialization,
    roomLabel: doctor.roomLabel ?? null,
    visitDate: visitDateStr,
    nowServingToken,
    queueStatus,
    delayNote,
    eventSeq,
    fairnessPolicy,
    gracePeriodMinutes,
    avgConsultMinutes,
    groups: {
      inConsultation: inConsultation ? mapRow(inConsultation) : null,
      next: next ? mapRow(next) : null,
      waiting: waiting.map(mapRow),
      done: done.map(mapRow),
    },
  };
}

export async function getDoctorTodayQueue(
  clinicId: string,
  doctorId: string,
  actorUserId?: string,
  actorRole?: Role,
) {
  const doctor = await prisma.doctor.findFirst({
    where: { id: doctorId, clinicId },
    include: {
      user: { select: { name: true } },
      clinic: { select: { timezone: true } },
    },
  });
  if (!doctor) {
    throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found in your clinic');
  }
  if (actorRole === 'doctor' && actorUserId && doctor.userId !== actorUserId) {
    throw new AppError(403, 'FORBIDDEN', 'Doctors can only access their own queue');
  }

  const visitDateStr = formatVisitDateInTimezone(new Date(), doctor.clinic.timezone);
  const visitDate = toDbDate(visitDateStr);

  const [doctorDay, appointments, recentDurations] = await Promise.all([
    prisma.doctorDay.upsert({
      where: { doctorId_visitDate: { doctorId: doctor.id, visitDate } },
      create: { doctorId: doctor.id, visitDate, queueStatus: 'open' },
      update: {},
    }),
    prisma.appointment.findMany({
      where: { doctorId: doctor.id, visitDate, clinicId },
      orderBy: [{ tokenNo: 'asc' }, { slotStart: 'asc' }],
      include: { patient: { select: { id: true, name: true, phone: true } } },
    }),
    getRecentConsultDurations(doctor.id),
  ]);

  return formatStaffQueueResponse(
    { ...doctor, roomLabel: doctorDay.roomLabel ?? doctor.roomLabel ?? null },
    visitDateStr,
    doctorDay.nowServingToken,
    doctorDay.queueStatus,
    doctorDay.delayNote,
    Number(doctorDay.eventSeq),
    doctorDay.fairnessPolicy,
    doctorDay.gracePeriodMinutes,
    appointments,
    recentDurations,
  );
}

export async function getPatientQueueSnapshot(
  patientId: string,
  appointmentId?: string,
): Promise<PatientQueueSnapshot> {
  let target = appointmentId
    ? await prisma.appointment.findFirst({
        where: { id: appointmentId, patientId },
        include: {
          clinic: { select: { name: true, timezone: true } },
          doctor: { include: { user: { select: { name: true } } } },
        },
      })
    : null;

  if (appointmentId && !target) {
    throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found');
  }

  if (!target) {
    const active = await prisma.appointment.findMany({
      where: {
        patientId,
        status: { in: ['in_consultation', 'checked_in', 'booked'] },
      },
      orderBy: [{ slotStart: 'asc' }],
      include: {
        clinic: { select: { name: true, timezone: true } },
        doctor: { include: { user: { select: { name: true } } } },
      },
    });

    const todayMatch = active.find(
      (a) => fromDbDate(a.visitDate) === formatVisitDateInTimezone(new Date(), a.clinic.timezone),
    );
    target = todayMatch ?? active[0] ?? null;
  }

  if (!target) {
    throw new AppError(404, 'NO_ACTIVE_APPOINTMENT', 'No active appointment found');
  }

  const visitDateStr = fromDbDate(target.visitDate);
  const [doctorDay, dayAppointments, recentDurations] = await Promise.all([
    prisma.doctorDay.findUnique({
      where: {
        doctorId_visitDate: { doctorId: target.doctorId, visitDate: target.visitDate },
      },
    }),
    prisma.appointment.findMany({
      where: { doctorId: target.doctorId, visitDate: target.visitDate },
      orderBy: [{ tokenNo: 'asc' }, { slotStart: 'asc' }],
      select: {
        id: true,
        tokenNo: true,
        status: true,
        slotStart: true,
        checkedInAt: true,
        consultStartedAt: true,
        source: true,
        queuePriority: true,
        isLateArrival: true,
      },
    }),
    getRecentConsultDurations(target.doctorId),
  ]);

  const metricsById = computeQueueMetricsForDay(
    dayAppointments,
    target.doctor.avgConsultMinutes,
    recentDurations,
    doctorDay,
  );
  const metrics = metricsById.get(target.id) ?? {
    patientsAhead: 0,
    waitEstimate: estimateWaitTime({
      patientsAhead: 0,
      recentConsultDurationsMin: recentDurations,
      fallbackAvgMinutes: target.doctor.avgConsultMinutes,
      currentConsultElapsedMin: null,
    }),
  };

  return {
    appointmentId: target.id,
    doctorId: target.doctorId,
    doctorName: target.doctor.user.name,
    roomLabel: doctorDay?.roomLabel ?? target.doctor.roomLabel ?? null,
    clinicName: target.clinic.name,
    visitDate: visitDateStr,
    slotStart: target.slotStart.toISOString(),
    status: target.status,
    yourToken: target.tokenNo,
    nowServingToken: doctorDay?.nowServingToken ?? 0,
    patientsAhead: metrics.patientsAhead,
    queueStatus: doctorDay?.queueStatus ?? 'open',
    delayNote: doctorDay?.delayNote ?? null,
    eventSeq: Number(doctorDay?.eventSeq ?? 0),
    waitEstimate: metrics.waitEstimate,
  };
}

/**
 * Public waiting-room board: returns clinic + doctor names and token numbers ONLY.
 * Never returns patient names, phone numbers, or emails.
 */
export async function getPublicWaitingBoard(clinicSlug: string) {
  const clinic = await prisma.clinic.findUnique({
    where: { slug: clinicSlug },
    select: { id: true, name: true, slug: true, timezone: true },
  });
  if (!clinic) {
    throw new AppError(404, 'CLINIC_NOT_FOUND', 'Clinic not found');
  }

  const visitDateStr = formatVisitDateInTimezone(new Date(), clinic.timezone);
  const visitDate = toDbDate(visitDateStr);

  const doctors = await prisma.doctor.findMany({
    where: { clinicId: clinic.id, isActive: true },
    orderBy: { user: { name: 'asc' } },
    select: {
      id: true,
      specialization: true,
      roomLabel: true,
      user: { select: { name: true } },
      doctorDays: {
        where: { visitDate },
        select: {
          nowServingToken: true,
          queueStatus: true,
          delayNote: true,
          eventSeq: true,
          roomLabel: true,
        },
      },
    },
  });

  const maxEventSeq = doctors.reduce(
    (max, d) => Math.max(max, Number(d.doctorDays[0]?.eventSeq ?? 0)),
    0,
  );

  return {
    clinic: {
      name: clinic.name,
      slug: clinic.slug,
      timezone: clinic.timezone,
      visitDate: visitDateStr,
    },
    eventSeq: maxEventSeq,
    doctors: doctors.map((d) => ({
      doctorId: d.id,
      doctorName: d.user.name,
      specialization: d.specialization,
      roomLabel: d.doctorDays[0]?.roomLabel ?? d.roomLabel ?? null,
      nowServingToken: d.doctorDays[0]?.nowServingToken ?? 0,
      queueStatus: d.doctorDays[0]?.queueStatus ?? 'open',
      delayNote: d.doctorDays[0]?.delayNote ?? null,
    })),
  };
}

export async function checkInAppointment(
  clinicId: string,
  actorUserId: string,
  appointmentId: string,
) {
  const updated = await prisma.$transaction(async (tx) => {
    const appt = await tx.appointment.findFirst({
      where: { id: appointmentId, clinicId },
      include: { doctor: { select: { avgConsultMinutes: true } } },
    });
    if (!appt) {
      throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found in your clinic');
    }

    if (!canTransition(appt.status, 'checked_in')) {
      if (
        appt.status === 'checked_in' ||
        appt.status === 'in_consultation' ||
        appt.status === 'completed'
      ) {
        throw new AppError(409, 'ALREADY_CHECKED_IN', 'Patient has already checked in');
      }
      throw new AppError(
        409,
        'INVALID_STATE_TRANSITION',
        `Cannot check in from status ${appt.status}`,
      );
    }

    const now = new Date();
    const doctorDay = await tx.doctorDay.upsert({
      where: { doctorId_visitDate: { doctorId: appt.doctorId, visitDate: appt.visitDate } },
      create: { doctorId: appt.doctorId, visitDate: appt.visitDate, queueStatus: 'open' },
      update: {},
    });

    const isLateArrival = isArrivalPastGracePeriod(
      appt.slotStart,
      now,
      doctorDay.gracePeriodMinutes,
    );

    const dayAppts = await tx.appointment.findMany({
      where: { doctorId: appt.doctorId, visitDate: appt.visitDate },
      select: {
        id: true,
        tokenNo: true,
        status: true,
        slotStart: true,
        checkedInAt: true,
        consultStartedAt: true,
        source: true,
        queuePriority: true,
        isLateArrival: true,
      },
    });
    const recent = await getRecentConsultDurations(appt.doctorId);
    const updatedDayList = dayAppts.map((a) =>
      a.id === appt.id
        ? { ...a, status: 'checked_in' as const, checkedInAt: now, isLateArrival }
        : a,
    );
    const metrics = computeQueueMetricsForDay(
      updatedDayList,
      appt.doctor.avgConsultMinutes,
      recent,
      doctorDay,
    ).get(appt.id);

    const res = await tx.appointment.update({
      where: { id: appt.id },
      data: {
        status: 'checked_in',
        checkedInAt: now,
        isLateArrival,
        ...(isLateArrival ? { statusReason: 'late_arrival' } : {}),
        ...(metrics
          ? {
              predictedWaitMin: metrics.waitEstimate.minMinutes,
              predictedWaitMax: metrics.waitEstimate.maxMinutes,
            }
          : {}),
      },
    });

    await recordQueueEvent(tx, {
      clinicId,
      doctorId: appt.doctorId,
      visitDate: appt.visitDate,
      appointmentId: appt.id,
      actorUserId,
      eventType: 'QUEUE_CHECK_IN',
      reasonCode: isLateArrival ? 'late_arrival' : null,
      metadata: { tokenNo: appt.tokenNo, isLateArrival },
    });

    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'QUEUE_CHECK_IN',
      entityType: 'appointment',
      entityId: appt.id,
      metadata: { tokenNo: appt.tokenNo, isLateArrival },
    });

    return res;
  });

  await broadcastDoctorDayUpdate(updated.doctorId, fromDbDate(updated.visitDate));
  return updated;
}

export async function inspectByQrOrRef(
  actor: { sub: string; role: Role; clinicId: string },
  rawCode: string,
) {
  const trimmed = extractQrToken(rawCode);
  let apptId: string | null = null;
  let expectedRef: string | null = null;

  if (trimmed.startsWith('v2.') || trimmed.startsWith('v1.')) {
    const verified = verifyQrPassToken(trimmed);
    if (!verified.valid) {
      if (verified.reason === 'expired') {
        throw new AppError(
          410,
          'QR_EXPIRED',
          'QR pass has expired; look up the appointment using its reference code',
        );
      }
      throw new AppError(401, 'INVALID_QR_TOKEN', 'QR pass signature is invalid or tampered with');
    }
    apptId = verified.appointmentId;
    expectedRef = verified.refCode;
  } else if (!/^CQ-[A-Z0-9]{4,12}$/i.test(trimmed)) {
    throw new AppError(400, 'INVALID_QR_TOKEN', 'Not a valid ClinicQ QR pass or reference code');
  }

  const appt = await prisma.appointment.findFirst({
    where: apptId ? { id: apptId } : { refCode: trimmed.toUpperCase(), clinicId: actor.clinicId },
    include: {
      doctor: {
        select: {
          id: true,
          userId: true,
          specialization: true,
          roomLabel: true,
          user: { select: { name: true } },
        },
      },
      clinic: { select: { id: true, name: true, address: true, timezone: true } },
      service: { select: { name: true, durationMinutes: true } },
      patient: { select: { name: true, phone: true } },
    },
  });

  if (!appt) {
    throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found for this pass');
  }
  if (expectedRef && appt.refCode && appt.refCode !== expectedRef) {
    throw new AppError(401, 'INVALID_QR_TOKEN', 'QR pass reference mismatch');
  }
  if (appt.clinicId !== actor.clinicId) {
    throw new AppError(403, 'WRONG_CLINIC', 'This appointment pass belongs to another clinic');
  }
  if (actor.role === 'doctor' && appt.doctor.userId !== actor.sub) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Doctors can only inspect passes for their own patients',
    );
  }

  return {
    id: appt.id,
    refCode: appt.refCode,
    tokenNo: appt.tokenNo,
    status: appt.status,
    visitDate: fromDbDate(appt.visitDate),
    slotStart: appt.slotStart.toISOString(),
    slotEnd: appt.slotEnd.toISOString(),
    patient: appt.patient,
    doctor: {
      id: appt.doctor.id,
      specialization: appt.doctor.specialization,
      roomLabel: appt.doctor.roomLabel,
      user: { name: appt.doctor.user.name },
    },
    clinic: appt.clinic,
    service: appt.service,
    canCheckIn:
      (actor.role === 'receptionist' || actor.role === 'admin') &&
      canTransition(appt.status, 'checked_in'),
  };
}

export async function checkInByQrOrRef(clinicId: string, actorUserId: string, code: string) {
  const trimmed = extractQrToken(code);
  let appointmentId: string | null = null;

  if (trimmed.startsWith('v2.') || trimmed.startsWith('v1.')) {
    const verified = verifyQrPassToken(trimmed);
    if (!verified.valid) {
      if (verified.reason === 'expired') {
        throw new AppError(
          410,
          'QR_EXPIRED',
          'QR pass has expired; check in with the appointment reference code',
        );
      }
      throw new AppError(401, 'INVALID_QR_TOKEN', 'QR pass signature is invalid');
    }
    const appt = await prisma.appointment.findUnique({
      where: { id: verified.appointmentId },
      select: { id: true, clinicId: true, refCode: true },
    });
    if (!appt) {
      throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found');
    }
    if (appt.clinicId !== clinicId) {
      throw new AppError(403, 'WRONG_CLINIC', 'QR pass belongs to another clinic');
    }
    if (appt.refCode && appt.refCode !== verified.refCode) {
      throw new AppError(401, 'INVALID_QR_TOKEN', 'QR pass reference mismatch');
    }
    appointmentId = appt.id;
  } else {
    const found = await prisma.appointment.findFirst({
      where: { refCode: trimmed.toUpperCase(), clinicId },
      select: { id: true },
    });
    if (!found) {
      throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment reference not found');
    }
    appointmentId = found.id;
  }

  return checkInAppointment(clinicId, actorUserId, appointmentId);
}

export async function callNextPatient(
  clinicId: string,
  actorUserId: string,
  doctorId: string,
  actorRole?: Role,
) {
  const result = await withSerializableRetry(() =>
    prisma.$transaction(async (tx) => {
      const doctor = await tx.doctor.findFirst({
        where: { id: doctorId, clinicId },
        include: { clinic: { select: { timezone: true } } },
      });
      if (!doctor) {
        throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found in your clinic');
      }
      if (actorRole === 'doctor' && doctor.userId !== actorUserId) {
        throw new AppError(403, 'FORBIDDEN', 'Doctors can only manage their own queue');
      }

      const visitDateStr = formatVisitDateInTimezone(new Date(), doctor.clinic.timezone);
      const visitDate = toDbDate(visitDateStr);

      const dayState = await tx.doctorDay.upsert({
        where: { doctorId_visitDate: { doctorId: doctor.id, visitDate } },
        create: { doctorId: doctor.id, visitDate, queueStatus: 'open' },
        update: {},
      });
      if (dayState.queueStatus === 'paused') {
        throw new AppError(409, 'QUEUE_PAUSED', 'Resume the queue before calling the next patient');
      }

      const activeConsultation = await tx.appointment.findFirst({
        where: { doctorId: doctor.id, visitDate, status: 'in_consultation' },
      });
      if (activeConsultation) {
        throw new AppError(
          409,
          'CONSULTATION_IN_PROGRESS',
          'Complete the current consultation before calling the next patient',
        );
      }

      const checkedInCandidates = await tx.appointment.findMany({
        where: { doctorId: doctor.id, visitDate, status: 'checked_in' },
      });
      const next = selectNextPatient(
        checkedInCandidates,
        (dayState.fairnessPolicy as FairnessPolicy) || 'scheduled_first',
      );
      if (!next) {
        throw new AppError(409, 'NO_CHECKED_IN_PATIENTS', 'No checked-in patients waiting');
      }

      if (!canTransition(next.status, 'in_consultation')) {
        throw new AppError(
          409,
          'INVALID_STATE_TRANSITION',
          `Cannot call next from status ${next.status}`,
        );
      }

      const now = new Date();
      const actualWaitMinutes = next.checkedInAt
        ? Math.max(0, Math.round(((now.getTime() - next.checkedInAt.getTime()) / 60_000) * 10) / 10)
        : null;

      const updated = await tx.appointment.update({
        where: { id: next.id },
        data: {
          status: 'in_consultation',
          consultStartedAt: now,
          ...(actualWaitMinutes !== null ? { actualWaitMinutes } : {}),
        },
      });

      await tx.doctorDay.update({
        where: { doctorId_visitDate: { doctorId: doctor.id, visitDate } },
        data: { nowServingToken: updated.tokenNo },
      });

      await recordQueueEvent(tx, {
        clinicId,
        doctorId: doctor.id,
        visitDate,
        appointmentId: updated.id,
        actorUserId,
        eventType: 'QUEUE_CALL_NEXT',
        metadata: { tokenNo: updated.tokenNo, actualWaitMinutes },
      });

      await recordAuditLog(tx, {
        clinicId,
        actorUserId,
        action: 'QUEUE_CALL_NEXT',
        entityType: 'appointment',
        entityId: updated.id,
        metadata: { doctorId: doctor.id, tokenNo: updated.tokenNo, actualWaitMinutes },
      });

      return { updated, visitDateStr };
    }),
  );

  await broadcastDoctorDayUpdate(doctorId, result.visitDateStr);
  return result.updated;
}

export async function completeAppointment(
  clinicId: string,
  actorUserId: string,
  appointmentId: string,
  actorRole?: Role,
) {
  const updated = await prisma.$transaction(async (tx) => {
    const appt = await tx.appointment.findFirst({
      where: { id: appointmentId, clinicId },
      include: { doctor: { select: { userId: true } } },
    });
    if (!appt) {
      throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found in your clinic');
    }
    if (actorRole === 'doctor' && appt.doctor.userId !== actorUserId) {
      throw new AppError(403, 'FORBIDDEN', 'Doctors can only manage their own queue');
    }

    if (!canTransition(appt.status, 'completed')) {
      throw new AppError(
        409,
        'INVALID_STATE_TRANSITION',
        `Cannot complete appointment from status ${appt.status}`,
      );
    }

    const res = await tx.appointment.update({
      where: { id: appt.id },
      data: { status: 'completed', consultEndedAt: new Date() },
    });

    await recordQueueEvent(tx, {
      clinicId,
      doctorId: appt.doctorId,
      visitDate: appt.visitDate,
      appointmentId: appt.id,
      actorUserId,
      eventType: 'QUEUE_COMPLETE',
      metadata: { tokenNo: appt.tokenNo },
    });

    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'QUEUE_COMPLETE',
      entityType: 'appointment',
      entityId: appt.id,
      metadata: { tokenNo: appt.tokenNo },
    });

    return res;
  });

  await broadcastDoctorDayUpdate(updated.doctorId, fromDbDate(updated.visitDate));
  return updated;
}

export async function markNoShow(
  clinicId: string,
  actorUserId: string,
  appointmentId: string,
  actorRole?: Role,
) {
  const updated = await prisma.$transaction(async (tx) => {
    const appt = await tx.appointment.findFirst({
      where: { id: appointmentId, clinicId },
      include: { doctor: { select: { userId: true } } },
    });
    if (!appt) {
      throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found in your clinic');
    }
    if (actorRole === 'doctor' && appt.doctor.userId !== actorUserId) {
      throw new AppError(403, 'FORBIDDEN', 'Doctors can only manage their own queue');
    }

    if (!canTransition(appt.status, 'no_show')) {
      throw new AppError(
        409,
        'INVALID_STATE_TRANSITION',
        `Cannot mark no_show from status ${appt.status}`,
      );
    }

    const res = await tx.appointment.update({
      where: { id: appt.id },
      data: { status: 'no_show', statusReason: 'grace_expired' },
    });

    await tx.notification.updateMany({
      where: { appointmentId: appt.id, status: 'pending' },
      data: { status: 'skipped', error: 'Marked no-show' },
    });
    await tx.notificationOutbox.updateMany({
      where: { appointmentId: appt.id, status: { in: ['pending', 'enqueued'] } },
      data: { status: 'skipped', lastError: 'Marked no-show' },
    });

    await recordQueueEvent(tx, {
      clinicId,
      doctorId: appt.doctorId,
      visitDate: appt.visitDate,
      appointmentId: appt.id,
      actorUserId,
      eventType: 'QUEUE_NO_SHOW',
      reasonCode: 'grace_expired',
      metadata: { tokenNo: appt.tokenNo, fromStatus: appt.status },
    });

    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'QUEUE_NO_SHOW',
      entityType: 'appointment',
      entityId: appt.id,
      metadata: { tokenNo: appt.tokenNo, fromStatus: appt.status },
    });

    return res;
  });

  await broadcastDoctorDayUpdate(updated.doctorId, fromDbDate(updated.visitDate));
  return updated;
}

export async function overrideQueuePriority(
  clinicId: string,
  actorUserId: string,
  appointmentId: string,
  input: QueueOverrideInput,
) {
  const updated = await prisma.$transaction(async (tx) => {
    const appt = await tx.appointment.findFirst({
      where: { id: appointmentId, clinicId },
    });
    if (!appt) {
      throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found in your clinic');
    }
    if (appt.status !== 'checked_in' && appt.status !== 'booked') {
      throw new AppError(
        409,
        'INVALID_STATE_TRANSITION',
        'Can only override active waiting patients',
      );
    }

    const res = await tx.appointment.update({
      where: { id: appt.id },
      data: {
        queuePriority: input.queuePriority,
        statusReason: input.reasonCode,
        adminNote: input.reason,
      },
    });

    await recordQueueEvent(tx, {
      clinicId,
      doctorId: appt.doctorId,
      visitDate: appt.visitDate,
      appointmentId: appt.id,
      actorUserId,
      eventType: 'QUEUE_OVERRIDE',
      reasonCode: input.reasonCode,
      metadata: {
        tokenNo: appt.tokenNo,
        previousPriority: appt.queuePriority,
        newPriority: input.queuePriority,
        reason: input.reason,
      },
    });

    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'QUEUE_OVERRIDE',
      entityType: 'appointment',
      entityId: appt.id,
      metadata: {
        tokenNo: appt.tokenNo,
        queuePriority: input.queuePriority,
        reason: input.reason,
        reasonCode: input.reasonCode,
      },
    });

    return res;
  });

  await broadcastDoctorDayUpdate(updated.doctorId, fromDbDate(updated.visitDate));
  return updated;
}

export async function updateQueueNote(
  clinicId: string,
  actorUserId: string,
  appointmentId: string,
  adminNote: string,
  actorRole?: Role,
) {
  const updated = await prisma.$transaction(async (tx) => {
    const appt = await tx.appointment.findFirst({
      where: { id: appointmentId, clinicId },
      include: { doctor: { select: { userId: true } } },
    });
    if (!appt) {
      throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found in your clinic');
    }
    if (actorRole === 'doctor' && appt.doctor.userId !== actorUserId) {
      throw new AppError(403, 'FORBIDDEN', 'Doctors can only update notes on their own queue');
    }

    const res = await tx.appointment.update({
      where: { id: appt.id },
      data: { adminNote: adminNote.trim() || null },
    });

    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'QUEUE_NOTE_UPDATED',
      entityType: 'appointment',
      entityId: appt.id,
    });

    return res;
  });

  await broadcastDoctorDayUpdate(updated.doctorId, fromDbDate(updated.visitDate));
  return updated;
}

export async function updateDoctorDayFairnessPolicy(
  clinicId: string,
  actorUserId: string,
  doctorId: string,
  input: { gracePeriodMinutes?: number; fairnessPolicy?: FairnessPolicy },
) {
  const doctor = await prisma.doctor.findFirst({
    where: { id: doctorId, clinicId },
    include: { clinic: { select: { timezone: true } } },
  });
  if (!doctor) {
    throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found in your clinic');
  }

  const visitDateStr = formatVisitDateInTimezone(new Date(), doctor.clinic.timezone);
  const visitDate = toDbDate(visitDateStr);

  const day = await prisma.$transaction(async (tx) => {
    const res = await tx.doctorDay.upsert({
      where: { doctorId_visitDate: { doctorId: doctor.id, visitDate } },
      create: {
        doctorId: doctor.id,
        visitDate,
        gracePeriodMinutes: input.gracePeriodMinutes ?? 15,
        fairnessPolicy: input.fairnessPolicy ?? 'scheduled_first',
      },
      update: {
        ...(input.gracePeriodMinutes !== undefined
          ? { gracePeriodMinutes: input.gracePeriodMinutes }
          : {}),
        ...(input.fairnessPolicy !== undefined ? { fairnessPolicy: input.fairnessPolicy } : {}),
      },
    });

    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'FAIRNESS_POLICY_UPDATED',
      entityType: 'doctor_day',
      entityId: `${doctor.id}:${visitDateStr}`,
      metadata: input,
    });

    return res;
  });

  await broadcastDoctorDayUpdate(doctor.id, visitDateStr);
  return {
    doctorId: doctor.id,
    visitDate: visitDateStr,
    gracePeriodMinutes: day.gracePeriodMinutes,
    fairnessPolicy: day.fairnessPolicy,
  };
}

export async function getDoctorDayTimeline(
  clinicId: string,
  doctorId: string,
  actorUserId?: string,
  actorRole?: Role,
) {
  const doctor = await prisma.doctor.findFirst({
    where: { id: doctorId, clinicId },
    include: { clinic: { select: { timezone: true } } },
  });
  if (!doctor) {
    throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found in your clinic');
  }
  if (actorRole === 'doctor' && actorUserId && doctor.userId !== actorUserId) {
    throw new AppError(403, 'FORBIDDEN', 'Doctors can only access their own timeline');
  }

  const visitDateStr = formatVisitDateInTimezone(new Date(), doctor.clinic.timezone);
  const visitDate = toDbDate(visitDateStr);

  const events = await prisma.queueEvent.findMany({
    where: { clinicId, doctorId: doctor.id, visitDate },
    orderBy: [{ eventSeq: 'desc' }],
    take: 100,
    include: {
      actor: { select: { name: true, role: true } },
    },
  });

  return {
    doctorId: doctor.id,
    visitDate: visitDateStr,
    events: events.map((e) => ({
      id: e.id,
      eventType: e.eventType,
      eventSeq: Number(e.eventSeq),
      appointmentId: e.appointmentId,
      reasonCode: e.reasonCode,
      metadata: e.metadata,
      actorName: e.actor?.name ?? 'System',
      actorRole: e.actor?.role ?? 'system',
      createdAt: e.createdAt.toISOString(),
    })),
  };
}

export async function pauseDoctorQueue(
  clinicId: string,
  actorUserId: string,
  doctorId: string,
  input: PauseQueueInput,
  actorRole?: Role,
) {
  const doctor = await prisma.doctor.findFirst({
    where: { id: doctorId, clinicId },
    include: { clinic: { select: { timezone: true } } },
  });
  if (!doctor) {
    throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found in your clinic');
  }
  if (actorRole === 'doctor' && doctor.userId !== actorUserId) {
    throw new AppError(403, 'FORBIDDEN', 'Doctors can only pause their own queue');
  }

  const visitDateStr = formatVisitDateInTimezone(new Date(), doctor.clinic.timezone);
  const visitDate = toDbDate(visitDateStr);
  const delayNote =
    input.delayMessage ??
    (input.delayMinutes
      ? `Doctor is running ~${input.delayMinutes} min late`
      : 'Queue paused briefly');
  const now = new Date();

  const day = await prisma.$transaction(async (tx) => {
    const res = await tx.doctorDay.upsert({
      where: { doctorId_visitDate: { doctorId: doctor.id, visitDate } },
      create: {
        doctorId: doctor.id,
        visitDate,
        queueStatus: 'paused',
        delayNote,
        pauseStartedAt: now,
        pauseDurationMinutes: input.delayMinutes ?? null,
      },
      update: {
        queueStatus: 'paused',
        delayNote,
        pauseStartedAt: now,
        pauseDurationMinutes: input.delayMinutes ?? null,
      },
    });

    await recordQueueEvent(tx, {
      clinicId,
      doctorId: doctor.id,
      visitDate,
      actorUserId,
      eventType: 'QUEUE_PAUSED',
      reasonCode: 'doctor_break',
      metadata: { delayNote, delayMinutes: input.delayMinutes ?? null },
    });

    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'QUEUE_PAUSED',
      entityType: 'doctor_day',
      entityId: `${doctor.id}:${visitDateStr}`,
      metadata: { delayNote, notifyPatients: input.notifyPatients },
    });

    return res;
  });

  if (input.notifyPatients) {
    await triggerDelayNotices(doctor.id, visitDate);
  }
  await broadcastDoctorDayUpdate(doctor.id, visitDateStr);

  return {
    doctorId: doctor.id,
    visitDate: visitDateStr,
    queueStatus: day.queueStatus,
    delayNote: day.delayNote,
  };
}

export async function resumeDoctorQueue(
  clinicId: string,
  actorUserId: string,
  doctorId: string,
  actorRole?: Role,
) {
  const doctor = await prisma.doctor.findFirst({
    where: { id: doctorId, clinicId },
    include: { clinic: { select: { timezone: true } } },
  });
  if (!doctor) {
    throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found in your clinic');
  }
  if (actorRole === 'doctor' && doctor.userId !== actorUserId) {
    throw new AppError(403, 'FORBIDDEN', 'Doctors can only resume their own queue');
  }

  const visitDateStr = formatVisitDateInTimezone(new Date(), doctor.clinic.timezone);
  const visitDate = toDbDate(visitDateStr);

  const day = await prisma.$transaction(async (tx) => {
    const res = await tx.doctorDay.upsert({
      where: { doctorId_visitDate: { doctorId: doctor.id, visitDate } },
      create: {
        doctorId: doctor.id,
        visitDate,
        queueStatus: 'open',
        delayNote: null,
        pauseStartedAt: null,
        pauseDurationMinutes: null,
      },
      update: {
        queueStatus: 'open',
        delayNote: null,
        pauseStartedAt: null,
        pauseDurationMinutes: null,
      },
    });

    await recordQueueEvent(tx, {
      clinicId,
      doctorId: doctor.id,
      visitDate,
      actorUserId,
      eventType: 'QUEUE_RESUMED',
    });

    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'QUEUE_RESUMED',
      entityType: 'doctor_day',
      entityId: `${doctor.id}:${visitDateStr}`,
    });

    return res;
  });

  await broadcastDoctorDayUpdate(doctor.id, visitDateStr);
  return {
    doctorId: doctor.id,
    visitDate: visitDateStr,
    queueStatus: day.queueStatus,
    delayNote: day.delayNote,
  };
}

export async function previewWalkInSlot(clinicId: string, doctorId: string) {
  const doctor = await prisma.doctor.findFirst({
    where: { id: doctorId, clinicId, isActive: true },
    include: { clinic: { select: { timezone: true } } },
  });
  if (!doctor) {
    throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found in your clinic');
  }

  const now = new Date();
  const visitDateStr = formatVisitDateInTimezone(now, doctor.clinic.timezone);
  const visitDate = toDbDate(visitDateStr);
  const [freeSlots, dayAppts, doctorDay] = await Promise.all([
    generateSlots(prisma, doctor.id, visitDateStr, now),
    prisma.appointment.findMany({
      where: { doctorId: doctor.id, visitDate },
      select: { tokenNo: true, slotEnd: true, status: true },
    }),
    prisma.doctorDay.findUnique({
      where: { doctorId_visitDate: { doctorId: doctor.id, visitDate } },
    }),
  ]);

  const maxToken = Math.max(
    doctorDay?.nextTokenNo ?? 0,
    dayAppts.reduce((m, a) => Math.max(m, a.tokenNo), 0),
  );

  if (freeSlots.length > 0) {
    const nextFree = freeSlots[0]!;
    return {
      doctorId: doctor.id,
      slotStart: nextFree.slotStart.toISOString(),
      slotEnd: nextFree.slotEnd.toISOString(),
      tokenNo: maxToken + 1,
      isOverflow: false,
    };
  }

  const activeEndMs = dayAppts
    .filter((a) => a.status !== 'cancelled')
    .reduce((m, a) => Math.max(m, a.slotEnd.getTime()), 0);
  const baselineMs = Math.max(now.getTime(), activeEndMs);
  const overflowStart = new Date(Math.ceil(baselineMs / 60_000) * 60_000 + 60_000);
  const overflowEnd = new Date(overflowStart.getTime() + doctor.slotMinutes * 60_000);

  return {
    doctorId: doctor.id,
    slotStart: overflowStart.toISOString(),
    slotEnd: overflowEnd.toISOString(),
    tokenNo: maxToken + 1,
    isOverflow: true,
  };
}

/**
 * Adds a walk-in patient atomically into the next open future slot or overflow window,
 * using the unified row-locked daily token counter (`allocateNextToken`) + transactional outbox.
 */
export async function addWalkInPatient(clinicId: string, actorUserId: string, input: WalkInInput) {
  try {
    const created = await withSerializableRetry(() =>
      prisma.$transaction(
        async (tx) => {
          const doctor = await tx.doctor.findFirst({
            where: { id: input.doctorId, clinicId, isActive: true },
            include: { clinic: { select: { id: true, timezone: true } } },
          });
          if (!doctor) {
            throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found in your clinic');
          }

          let patient = await tx.user.findUnique({ where: { phone: input.phone } });
          if (patient && patient.role !== 'patient') {
            throw new AppError(400, 'INVALID_PATIENT_PHONE', 'Phone belongs to a staff account');
          }
          if (!patient) {
            patient = await tx.user.create({
              data: {
                role: 'patient',
                name: input.name,
                phone: input.phone,
                consentAcceptedAt: new Date(),
              },
            });
          }

          const now = new Date();
          const visitDateStr = formatVisitDateInTimezone(now, doctor.clinic.timezone);
          const visitDate = toDbDate(visitDateStr);

          const freeSlots = await generateSlots(tx, doctor.id, visitDateStr, now);
          let chosenSlotStart: Date;
          let chosenSlotEnd: Date;
          let isOverflow = false;

          if (freeSlots.length > 0) {
            const nextFree = freeSlots[0]!;
            chosenSlotStart = nextFree.slotStart;
            chosenSlotEnd = nextFree.slotEnd;
          } else {
            if (!input.allowOverflow) {
              throw new AppError(409, 'NO_FREE_SLOTS', 'No free slots remaining today');
            }
            const dayAppts = await tx.appointment.findMany({
              where: { doctorId: doctor.id, visitDate, status: { not: 'cancelled' } },
              orderBy: [{ slotEnd: 'desc' }],
              select: { slotEnd: true },
            });
            const maxEndMs = dayAppts.reduce((m, a) => Math.max(m, a.slotEnd.getTime()), 0);
            const baselineMs = Math.max(now.getTime(), maxEndMs);
            chosenSlotStart = new Date(Math.ceil(baselineMs / 60_000) * 60_000 + 60_000);
            chosenSlotEnd = new Date(chosenSlotStart.getTime() + doctor.slotMinutes * 60_000);
            isOverflow = true;
          }

          if (input.serviceId) {
            const service = await tx.clinicService.findFirst({
              where: { id: input.serviceId, clinicId: doctor.clinicId, isActive: true },
              select: { id: true },
            });
            if (!service) {
              throw new AppError(400, 'INVALID_SERVICE', 'Consultation service is unavailable');
            }
          }

          const chosenTokenNo = await allocateNextToken(tx, doctor.id, visitDate);
          const appointmentId = crypto.randomUUID();
          const refCode = generateAppointmentRefCode(appointmentId);

          const [doctorDay, existingDayAppts, recentDurations] = await Promise.all([
            tx.doctorDay.upsert({
              where: { doctorId_visitDate: { doctorId: doctor.id, visitDate } },
              create: { doctorId: doctor.id, visitDate, queueStatus: 'open' },
              update: {},
            }),
            tx.appointment.findMany({
              where: { doctorId: doctor.id, visitDate },
              select: {
                id: true,
                tokenNo: true,
                status: true,
                slotStart: true,
                checkedInAt: true,
                consultStartedAt: true,
                source: true,
                queuePriority: true,
                isLateArrival: true,
              },
            }),
            getRecentConsultDurations(doctor.id),
          ]);
          const projectedMetrics = computeQueueMetricsForDay(
            [
              ...existingDayAppts,
              {
                id: appointmentId,
                tokenNo: chosenTokenNo,
                status: 'checked_in',
                slotStart: chosenSlotStart,
                checkedInAt: now,
                consultStartedAt: null,
                source: 'walk_in',
                queuePriority: 0,
                isLateArrival: false,
              },
            ],
            doctor.avgConsultMinutes,
            recentDurations,
            doctorDay,
          ).get(appointmentId);

          const appt = await tx.appointment.create({
            data: {
              id: appointmentId,
              clinicId,
              doctorId: doctor.id,
              patientId: patient.id,
              serviceId: input.serviceId ?? null,
              visitDate,
              slotStart: chosenSlotStart,
              slotEnd: chosenSlotEnd,
              tokenNo: chosenTokenNo,
              refCode,
              status: 'checked_in',
              checkedInAt: now,
              source: 'walk_in',
              idempotencyKey: `walkin-${crypto.randomUUID()}`,
              ...(projectedMetrics
                ? {
                    predictedWaitMin: projectedMetrics.waitEstimate.minMinutes,
                    predictedWaitMax: projectedMetrics.waitEstimate.maxMinutes,
                  }
                : {}),
            },
            include: {
              patient: { select: { id: true, name: true, phone: true } },
              doctor: { include: { user: { select: { name: true } } } },
            },
          });

          await recordQueueEvent(tx, {
            clinicId,
            doctorId: doctor.id,
            visitDate,
            appointmentId: appt.id,
            actorUserId,
            eventType: 'WALK_IN_ADDED',
            reasonCode: isOverflow ? 'walk_in_overflow' : null,
            metadata: { doctorId: doctor.id, tokenNo: appt.tokenNo, isOverflow },
          });

          await recordAuditLog(tx, {
            clinicId,
            actorUserId,
            action: 'WALK_IN_ADDED',
            entityType: 'appointment',
            entityId: appt.id,
            metadata: { doctorId: doctor.id, tokenNo: appt.tokenNo, isOverflow },
          });

          const outboxItems = await createOutboxNotificationsTx(tx, {
            appointmentId: appt.id,
            clinicId,
            patientId: patient.id,
            slotStart: chosenSlotStart,
            timezone: doctor.clinic.timezone,
            locale: patient.preferredLocale,
            quietHoursStart: patient.quietHoursStart,
            quietHoursEnd: patient.quietHoursEnd,
            optedOut: patient.optedOut,
            deletedAt: patient.deletedAt,
          });

          return { appt, visitDateStr, isOverflow, outboxItems };
        },
        { maxWait: 10000, timeout: 15000 },
      ),
    );

    await dispatchOutboxItems(
      created.outboxItems.map((i) => ({ ...i, appointmentId: created.appt.id })),
    ).catch(() => undefined);
    await broadcastDoctorDayUpdate(created.appt.doctorId, created.visitDateStr);

    return {
      appointment: created.appt,
      isOverflow: created.isOverflow,
    };
  } catch (err) {
    if (isPrismaUniqueViolation(err)) {
      throw new AppError(409, 'SLOT_TAKEN', 'Walk-in slot race; please retry');
    }
    throw err;
  }
}

export async function updateDoctorDayRoomLabel(
  clinicId: string,
  actorUserId: string,
  actorRole: Role,
  doctorId: string,
  roomLabel: string | null,
) {
  const doctor = await prisma.doctor.findFirst({
    where: { id: doctorId, clinicId },
    include: { clinic: { select: { timezone: true } } },
  });
  if (!doctor) {
    throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found in your clinic');
  }
  if (actorRole === 'doctor' && doctor.userId !== actorUserId) {
    throw new AppError(403, 'FORBIDDEN', 'Doctors can only update their own consultation room');
  }

  const visitDateStr = formatVisitDateInTimezone(new Date(), doctor.clinic.timezone);
  const visitDate = toDbDate(visitDateStr);

  await prisma.$transaction(async (tx) => {
    await tx.doctor.update({
      where: { id: doctor.id },
      data: { roomLabel },
    });
    await tx.doctorDay.upsert({
      where: { doctorId_visitDate: { doctorId: doctor.id, visitDate } },
      create: { doctorId: doctor.id, visitDate, queueStatus: 'open', roomLabel },
      update: { roomLabel },
    });
    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'DOCTOR_ROOM_UPDATED',
      entityType: 'doctor',
      entityId: doctor.id,
      metadata: { roomLabel },
    });
  });

  invalidateClinicDoctorsCache(clinicId);
  await broadcastDoctorDayUpdate(doctor.id, visitDateStr).catch(() => undefined);

  return { doctorId: doctor.id, roomLabel };
}

export async function listShiftHandovers(clinicId: string) {
  const rows = await prisma.shiftHandover.findMany({
    where: { clinicId },
    orderBy: { createdAt: 'desc' },
    take: 20,
    include: {
      author: { select: { id: true, name: true, role: true } },
    },
  });

  return rows.map((h) => ({
    id: h.id,
    shiftLabel: h.shiftLabel,
    summary: h.summary,
    openActionItems: h.openActionItems,
    pendingCountSnapshot: h.pendingCountSnapshot,
    createdAt: h.createdAt.toISOString(),
    author: h.author,
  }));
}

export async function createShiftHandover(
  clinicId: string,
  actorUserId: string,
  input: ShiftHandoverInput,
) {
  const clinic = await prisma.clinic.findUnique({
    where: { id: clinicId },
    select: { timezone: true },
  });
  if (!clinic) {
    throw new AppError(404, 'CLINIC_NOT_FOUND', 'Clinic not found');
  }

  const visitDate = toDbDate(formatVisitDateInTimezone(new Date(), clinic.timezone));
  const pendingCount = await prisma.appointment.count({
    where: {
      clinicId,
      visitDate,
      status: { in: ['booked', 'checked_in', 'in_consultation'] },
    },
  });

  const saved = await prisma.$transaction(async (tx) => {
    const row = await tx.shiftHandover.create({
      data: {
        clinicId,
        authorUserId: actorUserId,
        shiftLabel: input.shiftLabel,
        summary: input.summary,
        openActionItems: input.openActionItems ?? null,
        pendingCountSnapshot: pendingCount,
      },
      include: {
        author: { select: { id: true, name: true, role: true } },
      },
    });
    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'SHIFT_HANDOVER_CREATED',
      entityType: 'shift_handover',
      entityId: row.id,
      metadata: { shiftLabel: row.shiftLabel, pendingCountSnapshot: pendingCount },
    });
    return row;
  });

  return {
    id: saved.id,
    shiftLabel: saved.shiftLabel,
    summary: saved.summary,
    openActionItems: saved.openActionItems,
    pendingCountSnapshot: saved.pendingCountSnapshot,
    createdAt: saved.createdAt.toISOString(),
    author: saved.author,
  };
}
