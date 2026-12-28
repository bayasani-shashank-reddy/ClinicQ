import {
  putScheduleSchema,
  timeToMinutes,
  type CreateExceptionInput,
  type LeaveApprovalInput,
  type PutScheduleInput,
  type Role,
} from '@clinicq/shared';
import { prisma } from '../../config/db.js';
import { AppError } from '../../utils/AppError.js';
import { recordAuditLog } from '../../utils/audit.js';
import {
  formatVisitDateInTimezone,
  fromDbDate,
  getWeekdayForDateStr,
  toDbDate,
} from '../../utils/timezone.js';
import { invalidateDoctorScheduleCache } from '../slots/service.js';

async function assertDoctorInClinic(
  clinicId: string,
  doctorId: string,
  actorUserId?: string,
  actorRole?: Role,
) {
  const doctor = await prisma.doctor.findFirst({
    where: { id: doctorId, clinicId },
    select: { id: true, clinicId: true, userId: true, draftRanges: true, slotMinutes: true },
  });
  if (!doctor) {
    throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found in your clinic');
  }
  if (actorRole === 'doctor' && actorUserId && doctor.userId !== actorUserId) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Doctors can only access or request leave for their own schedule',
    );
  }
  return doctor;
}

export async function getDoctorSchedule(
  clinicId: string,
  doctorId: string,
  actorUserId?: string,
  actorRole?: Role,
) {
  const doctor = await assertDoctorInClinic(clinicId, doctorId, actorUserId, actorRole);

  const [ranges, exceptions] = await Promise.all([
    prisma.doctorSchedule.findMany({
      where: { doctorId },
      orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }],
      select: { id: true, weekday: true, startTime: true, endTime: true },
    }),
    prisma.scheduleException.findMany({
      where: { doctorId },
      orderBy: { date: 'asc' },
      select: {
        id: true,
        date: true,
        kind: true,
        startTime: true,
        endTime: true,
        note: true,
        approvalStatus: true,
        requestedByUserId: true,
      },
    }),
  ]);

  return {
    doctorId,
    ranges,
    draftRanges: Array.isArray(doctor.draftRanges) ? doctor.draftRanges : null,
    exceptions: exceptions.map((e) => ({
      ...e,
      date: fromDbDate(e.date),
    })),
  };
}

export async function replaceDoctorSchedule(
  clinicId: string,
  actorUserId: string,
  doctorId: string,
  input: PutScheduleInput,
) {
  await assertDoctorInClinic(clinicId, doctorId);

  const doctor = await prisma.doctor.findFirst({
    where: { id: doctorId, clinicId },
    include: { clinic: { select: { timezone: true } } },
  });
  if (!doctor) {
    throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found in your clinic');
  }

  for (const r of input.ranges) {
    const startMin = timeToMinutes(r.startTime);
    const endMin = timeToMinutes(r.endTime);
    if (endMin <= startMin || endMin - startMin < doctor.slotMinutes) {
      throw new AppError(
        400,
        'INVALID_SCHEDULE_RANGE',
        `Range ${r.startTime}-${r.endTime} must span at least ${doctor.slotMinutes} minutes`,
      );
    }
  }

  const savedResult = await prisma.$transaction(async (tx) => {
    const todayStr = formatVisitDateInTimezone(new Date(), doctor.clinic.timezone);
    const futureAppts = await tx.appointment.findMany({
      where: {
        doctorId,
        visitDate: { gte: toDbDate(todayStr) },
        status: { in: ['booked', 'checked_in'] },
      },
      select: { id: true, visitDate: true, slotStart: true, slotEnd: true },
    });

    if (futureAppts.length > 0) {
      for (const appt of futureAppts) {
        const apptDateStr = fromDbDate(appt.visitDate);
        const weekday = getWeekdayForDateStr(apptDateStr);
        const hasException = await tx.scheduleException.findUnique({
          where: { doctorId_date: { doctorId, date: appt.visitDate } },
          select: { id: true },
        });
        if (hasException) {
          continue;
        }
        const localStart = new Intl.DateTimeFormat('en-GB', {
          timeZone: doctor.clinic.timezone,
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).format(appt.slotStart);
        const localEnd = new Intl.DateTimeFormat('en-GB', {
          timeZone: doctor.clinic.timezone,
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).format(appt.slotEnd);
        const sMin = timeToMinutes(localStart);
        const eMin = timeToMinutes(localEnd);
        const fitsNewSchedule = input.ranges.some(
          (r) =>
            r.weekday === weekday &&
            sMin >= timeToMinutes(r.startTime) &&
            eMin <= timeToMinutes(r.endTime),
        );
        if (!fitsNewSchedule) {
          throw new AppError(
            409,
            'SCHEDULE_CONFLICT_WITH_BOOKINGS',
            `Cannot remove hours on ${apptDateStr} that have active patient bookings`,
          );
        }
      }
    }

    await tx.doctorSchedule.deleteMany({ where: { doctorId } });

    if (input.ranges.length > 0) {
      await tx.doctorSchedule.createMany({
        data: input.ranges.map((r) => ({
          doctorId,
          weekday: r.weekday,
          startTime: r.startTime,
          endTime: r.endTime,
        })),
      });
    }

    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'SCHEDULE_UPDATED',
      entityType: 'doctor_schedule',
      entityId: doctorId,
      metadata: { rangeCount: input.ranges.length },
    });

    const saved = await tx.doctorSchedule.findMany({
      where: { doctorId },
      orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }],
      select: { id: true, weekday: true, startTime: true, endTime: true },
    });
    return { doctorId, ranges: saved };
  });

  invalidateDoctorScheduleCache(doctorId);
  return savedResult;
}

export async function saveDoctorScheduleDraft(
  clinicId: string,
  actorUserId: string,
  doctorId: string,
  input: PutScheduleInput,
) {
  const doctor = await assertDoctorInClinic(clinicId, doctorId);

  for (const r of input.ranges) {
    const startMin = timeToMinutes(r.startTime);
    const endMin = timeToMinutes(r.endTime);
    if (endMin <= startMin || endMin - startMin < doctor.slotMinutes) {
      throw new AppError(
        400,
        'INVALID_SCHEDULE_RANGE',
        `Draft range ${r.startTime}-${r.endTime} must span at least ${doctor.slotMinutes} minutes`,
      );
    }
  }

  await prisma.$transaction(async (tx) => {
    await tx.doctor.update({
      where: { id: doctorId },
      data: { draftRanges: input.ranges },
    });
    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'SCHEDULE_DRAFT_SAVED',
      entityType: 'doctor_schedule',
      entityId: doctorId,
      metadata: { rangeCount: input.ranges.length },
    });
  });

  return { doctorId, draftRanges: input.ranges };
}

export async function publishDoctorScheduleDraft(
  clinicId: string,
  actorUserId: string,
  doctorId: string,
) {
  const doctor = await assertDoctorInClinic(clinicId, doctorId);
  const parsed = putScheduleSchema.safeParse({ ranges: doctor.draftRanges });
  if (!parsed.success || parsed.data.ranges.length === 0) {
    throw new AppError(400, 'NO_SCHEDULE_DRAFT', 'No valid schedule draft found to publish');
  }

  const published = await replaceDoctorSchedule(clinicId, actorUserId, doctorId, parsed.data);
  await prisma.doctor.update({
    where: { id: doctorId },
    data: { draftRanges: null as unknown as undefined },
  });

  return published;
}

export async function upsertScheduleException(
  clinicId: string,
  actorUserId: string,
  actorRole: Role,
  doctorId: string,
  input: CreateExceptionInput,
) {
  await assertDoctorInClinic(clinicId, doctorId, actorUserId, actorRole);
  const dbDate = toDbDate(input.date);
  const approvalStatus = actorRole === 'doctor' ? 'pending' : 'approved';

  const exception = await prisma.$transaction(async (tx) => {
    const saved = await tx.scheduleException.upsert({
      where: { doctorId_date: { doctorId, date: dbDate } },
      create: {
        doctorId,
        date: dbDate,
        kind: input.kind,
        startTime: input.kind === 'custom_hours' ? (input.startTime ?? null) : null,
        endTime: input.kind === 'custom_hours' ? (input.endTime ?? null) : null,
        note: input.note ?? null,
        approvalStatus,
        requestedByUserId: actorUserId,
      },
      update: {
        kind: input.kind,
        startTime: input.kind === 'custom_hours' ? (input.startTime ?? null) : null,
        endTime: input.kind === 'custom_hours' ? (input.endTime ?? null) : null,
        note: input.note ?? null,
        approvalStatus,
        requestedByUserId: actorUserId,
      },
    });

    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: actorRole === 'doctor' ? 'LEAVE_REQUESTED' : 'SCHEDULE_EXCEPTION_SET',
      entityType: 'schedule_exception',
      entityId: saved.id,
      metadata: { doctorId, date: input.date, kind: input.kind, approvalStatus },
    });

    return saved;
  });

  invalidateDoctorScheduleCache(doctorId);

  return {
    id: exception.id,
    doctorId: exception.doctorId,
    date: fromDbDate(exception.date),
    kind: exception.kind,
    startTime: exception.startTime,
    endTime: exception.endTime,
    note: exception.note,
    approvalStatus: exception.approvalStatus,
    requestedByUserId: exception.requestedByUserId,
  };
}

export async function updateScheduleExceptionApproval(
  clinicId: string,
  actorUserId: string,
  doctorId: string,
  exceptionId: string,
  input: LeaveApprovalInput,
) {
  await assertDoctorInClinic(clinicId, doctorId);

  const updated = await prisma.$transaction(async (tx) => {
    const existing = await tx.scheduleException.findFirst({
      where: { id: exceptionId, doctorId },
    });
    if (!existing) {
      throw new AppError(404, 'EXCEPTION_NOT_FOUND', 'Schedule exception not found');
    }

    const saved = await tx.scheduleException.update({
      where: { id: existing.id },
      data: { approvalStatus: input.approvalStatus },
    });

    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: input.approvalStatus === 'approved' ? 'LEAVE_APPROVED' : 'LEAVE_REJECTED',
      entityType: 'schedule_exception',
      entityId: saved.id,
      metadata: { doctorId, date: fromDbDate(saved.date), approvalStatus: input.approvalStatus },
    });

    return saved;
  });

  invalidateDoctorScheduleCache(doctorId);

  return {
    id: updated.id,
    doctorId: updated.doctorId,
    date: fromDbDate(updated.date),
    kind: updated.kind,
    startTime: updated.startTime,
    endTime: updated.endTime,
    note: updated.note,
    approvalStatus: updated.approvalStatus,
    requestedByUserId: updated.requestedByUserId,
  };
}

export async function deleteScheduleException(
  clinicId: string,
  actorUserId: string,
  doctorId: string,
  exceptionId: string,
): Promise<{ deleted: boolean }> {
  await assertDoctorInClinic(clinicId, doctorId);

  const result = await prisma.$transaction(async (tx) => {
    const existing = await tx.scheduleException.findFirst({
      where: { id: exceptionId, doctorId },
    });
    if (!existing) {
      throw new AppError(404, 'EXCEPTION_NOT_FOUND', 'Schedule exception not found');
    }
    await tx.scheduleException.delete({ where: { id: existing.id } });
    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'SCHEDULE_EXCEPTION_DELETED',
      entityType: 'schedule_exception',
      entityId: existing.id,
      metadata: { doctorId, date: fromDbDate(existing.date) },
    });
    return { deleted: true };
  });

  invalidateDoctorScheduleCache(doctorId);
  return result;
}
