import bcrypt from 'bcrypt';
import type {
  BulkClosureInput,
  CreateDoctorInput,
  ReassignDoctorInput,
  UpdateDoctorInput,
} from '@clinicq/shared';
import { prisma } from '../../config/db.js';
import { AppError, isPrismaUniqueViolation } from '../../utils/AppError.js';
import { recordAuditLog } from '../../utils/audit.js';
import { toDbDate } from '../../utils/timezone.js';
import { invalidateClinicDoctorsCache } from '../clinics/service.js';
import { createOutboxNotificationsTx, dispatchOutboxItems } from '../notifications/service.js';
import { broadcastDoctorDayUpdate } from '../queue/service.js';
import { allocateNextToken, recordQueueEvent } from '../queue/tokenAllocator.js';
import { invalidateDoctorScheduleCache } from '../slots/service.js';

export async function listDoctorsForClinic(clinicId: string) {
  const rows = await prisma.doctor.findMany({
    where: { clinicId },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      clinicId: true,
      specialization: true,
      roomLabel: true,
      slotMinutes: true,
      avgConsultMinutes: true,
      isActive: true,
      user: {
        select: { id: true, name: true, email: true, phone: true },
      },
    },
  });

  return rows.map((d) => ({
    id: d.id,
    clinicId: d.clinicId,
    userId: d.user.id,
    name: d.user.name,
    email: d.user.email,
    phone: d.user.phone,
    specialization: d.specialization,
    roomLabel: d.roomLabel,
    slotMinutes: d.slotMinutes,
    avgConsultMinutes: d.avgConsultMinutes,
    isActive: d.isActive,
  }));
}

export async function createDoctorForClinic(
  clinicId: string,
  actorUserId: string,
  input: CreateDoctorInput,
) {
  const passwordHash = await bcrypt.hash(input.password, 10);

  try {
    const created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          role: 'doctor',
          name: input.name,
          email: input.email.toLowerCase(),
          phone: input.phone,
          passwordHash,
          clinicId,
          consentAcceptedAt: new Date(),
        },
      });

      const doctor = await tx.doctor.create({
        data: {
          clinicId,
          userId: user.id,
          specialization: input.specialization,
          roomLabel: input.roomLabel ?? null,
          slotMinutes: input.slotMinutes,
          avgConsultMinutes: input.avgConsultMinutes,
        },
      });

      await recordAuditLog(tx, {
        clinicId,
        actorUserId,
        action: 'DOCTOR_CREATED',
        entityType: 'doctor',
        entityId: doctor.id,
        metadata: { name: input.name, specialization: input.specialization },
      });

      return {
        id: doctor.id,
        clinicId: doctor.clinicId,
        userId: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        specialization: doctor.specialization,
        roomLabel: doctor.roomLabel,
        slotMinutes: doctor.slotMinutes,
        avgConsultMinutes: doctor.avgConsultMinutes,
        isActive: doctor.isActive,
      };
    });
    invalidateClinicDoctorsCache(clinicId);
    return created;
  } catch (err) {
    if (isPrismaUniqueViolation(err)) {
      throw new AppError(409, 'DUPLICATE_USER', 'A user with this email or phone already exists');
    }
    throw err;
  }
}

export async function updateDoctorForClinic(
  clinicId: string,
  actorUserId: string,
  doctorId: string,
  input: UpdateDoctorInput,
) {
  const result = await prisma.$transaction(async (tx) => {
    const existing = await tx.doctor.findFirst({
      where: { id: doctorId, clinicId },
      include: { user: true },
    });
    if (!existing) {
      throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found in your clinic');
    }

    if (input.name !== undefined) {
      await tx.user.update({
        where: { id: existing.userId },
        data: { name: input.name },
      });
    }

    const updated = await tx.doctor.update({
      where: { id: existing.id },
      data: {
        ...(input.specialization !== undefined ? { specialization: input.specialization } : {}),
        ...(input.roomLabel !== undefined ? { roomLabel: input.roomLabel } : {}),
        ...(input.slotMinutes !== undefined ? { slotMinutes: input.slotMinutes } : {}),
        ...(input.avgConsultMinutes !== undefined
          ? { avgConsultMinutes: input.avgConsultMinutes }
          : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      },
      include: { user: true },
    });

    if (input.isActive === false) {
      await tx.userSession.updateMany({
        where: {
          userId: existing.userId,
          OR: [{ revokedAt: null }, { revokedAt: { isSet: false } }],
        },
        data: { revokedAt: new Date() },
      });
    }

    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'DOCTOR_UPDATED',
      entityType: 'doctor',
      entityId: updated.id,
      metadata: { ...input },
    });

    return {
      id: updated.id,
      clinicId: updated.clinicId,
      userId: updated.userId,
      name: updated.user.name,
      email: updated.user.email,
      phone: updated.user.phone,
      specialization: updated.specialization,
      roomLabel: updated.roomLabel,
      slotMinutes: updated.slotMinutes,
      avgConsultMinutes: updated.avgConsultMinutes,
      isActive: updated.isActive,
    };
  });

  invalidateClinicDoctorsCache(clinicId);
  invalidateDoctorScheduleCache(doctorId);
  return result;
}

export async function deleteDoctorForClinic(
  clinicId: string,
  actorUserId: string,
  doctorId: string,
): Promise<{ deactivated: boolean }> {
  const result = await prisma.$transaction(async (tx) => {
    const existing = await tx.doctor.findFirst({
      where: { id: doctorId, clinicId },
    });
    if (!existing) {
      throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found in your clinic');
    }

    await tx.doctor.update({
      where: { id: existing.id },
      data: { isActive: false },
    });

    await tx.userSession.updateMany({
      where: {
        userId: existing.userId,
        OR: [{ revokedAt: null }, { revokedAt: { isSet: false } }],
      },
      data: { revokedAt: new Date() },
    });

    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'DOCTOR_DEACTIVATED',
      entityType: 'doctor',
      entityId: existing.id,
    });

    return { deactivated: true };
  });

  invalidateClinicDoctorsCache(clinicId);
  invalidateDoctorScheduleCache(doctorId);
  return result;
}

/**
 * FR-28: Atomically reassigns all active (`booked` / `checked_in`) appointments
 * for a doctor on `visitDate` to a substitute active doctor in the same clinic.
 */
export async function reassignDoctorAppointments(
  clinicId: string,
  actorUserId: string,
  sourceDoctorId: string,
  input: ReassignDoctorInput,
) {
  if (sourceDoctorId === input.targetDoctorId) {
    throw new AppError(400, 'SAME_DOCTOR', 'Source and substitute doctors must be different');
  }

  const visitDate = toDbDate(input.visitDate);

  const txResult = await prisma.$transaction(async (tx) => {
    const [sourceDoctor, targetDoctor] = await Promise.all([
      tx.doctor.findFirst({
        where: { id: sourceDoctorId, clinicId },
        include: { user: { select: { name: true } }, clinic: { select: { timezone: true } } },
      }),
      tx.doctor.findFirst({
        where: { id: input.targetDoctorId, clinicId, isActive: true },
        include: { user: { select: { name: true } } },
      }),
    ]);

    if (!sourceDoctor || !targetDoctor) {
      throw new AppError(
        404,
        'DOCTOR_NOT_FOUND',
        'Source or active substitute doctor not found in your clinic',
      );
    }

    const activeAppointments = await tx.appointment.findMany({
      where: {
        clinicId,
        doctorId: sourceDoctor.id,
        visitDate,
        status: { in: ['booked', 'checked_in'] },
      },
      orderBy: [{ slotStart: 'asc' }, { tokenNo: 'asc' }],
      include: {
        patient: {
          select: {
            id: true,
            preferredLocale: true,
            quietHoursStart: true,
            quietHoursEnd: true,
            optedOut: true,
            deletedAt: true,
          },
        },
      },
    });

    const targetExisting = await tx.appointment.findMany({
      where: {
        clinicId,
        doctorId: targetDoctor.id,
        visitDate,
        status: { not: 'cancelled' },
      },
      select: { slotStart: true, slotEnd: true },
    });

    const dispatchItems: Array<{
      notificationId: string;
      outboxId?: string;
      appointmentId: string;
      type: 'reschedule';
      delayMs: number;
    }> = [];

    for (const appt of activeAppointments) {
      const hasOverlap = targetExisting.some(
        (existing) => existing.slotStart < appt.slotEnd && existing.slotEnd > appt.slotStart,
      );
      if (hasOverlap) {
        throw new AppError(
          409,
          'REASSIGN_SLOT_CONFLICT',
          `Substitute doctor ${targetDoctor.user.name} already has a conflicting booking around ${appt.slotStart.toISOString()}`,
        );
      }
      targetExisting.push({ slotStart: appt.slotStart, slotEnd: appt.slotEnd });

      const newToken = await allocateNextToken(tx, targetDoctor.id, visitDate);

      await tx.appointment.update({
        where: { id: appt.id },
        data: {
          doctorId: targetDoctor.id,
          tokenNo: newToken,
        },
      });

      await recordQueueEvent(tx, {
        clinicId,
        doctorId: targetDoctor.id,
        visitDate,
        appointmentId: appt.id,
        actorUserId,
        eventType: 'doctor_reassigned',
        reasonCode: 'doctor_unavailable',
        metadata: {
          fromDoctorId: sourceDoctor.id,
          toDoctorId: targetDoctor.id,
          previousToken: appt.tokenNo,
          newToken,
        },
      });

      if (!appt.patient.optedOut && !appt.patient.deletedAt) {
        const items = await createOutboxNotificationsTx(tx, {
          appointmentId: appt.id,
          clinicId,
          patientId: appt.patient.id,
          slotStart: appt.slotStart,
          timezone: sourceDoctor.clinic.timezone,
          locale: appt.patient.preferredLocale,
          quietHoursStart: appt.patient.quietHoursStart,
          quietHoursEnd: appt.patient.quietHoursEnd,
          optedOut: appt.patient.optedOut,
          deletedAt: appt.patient.deletedAt,
          types: [{ type: 'reschedule', scheduledFor: new Date() }],
        });
        for (const item of items) {
          dispatchItems.push({
            notificationId: item.notificationId,
            outboxId: item.outboxId,
            appointmentId: appt.id,
            type: 'reschedule',
            delayMs: item.delayMs,
          });
        }
      }
    }

    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'DOCTOR_REASSIGNED',
      entityType: 'doctor',
      entityId: sourceDoctor.id,
      metadata: {
        targetDoctorId: targetDoctor.id,
        visitDate: input.visitDate,
        reassignedCount: activeAppointments.length,
      },
    });

    return {
      sourceDoctorId: sourceDoctor.id,
      targetDoctorId: targetDoctor.id,
      visitDate: input.visitDate,
      reassignedCount: activeAppointments.length,
      dispatchItems,
    };
  });

  if (txResult.dispatchItems.length > 0) {
    await dispatchOutboxItems(txResult.dispatchItems).catch(() => undefined);
  }

  invalidateDoctorScheduleCache(sourceDoctorId);
  invalidateDoctorScheduleCache(input.targetDoctorId);
  await Promise.all([
    broadcastDoctorDayUpdate(sourceDoctorId, input.visitDate).catch(() => undefined),
    broadcastDoctorDayUpdate(input.targetDoctorId, input.visitDate).catch(() => undefined),
  ]);

  return {
    sourceDoctorId: txResult.sourceDoctorId,
    targetDoctorId: txResult.targetDoctorId,
    visitDate: txResult.visitDate,
    reassignedCount: txResult.reassignedCount,
  };
}

/**
 * FR-58: Marks multiple dates as approved holiday closures across one or all clinic doctors.
 */
export async function applyBulkHolidayClosure(
  clinicId: string,
  actorUserId: string,
  input: BulkClosureInput,
) {
  const doctors = await prisma.doctor.findMany({
    where: {
      clinicId,
      isActive: true,
      ...(input.doctorIds && input.doctorIds.length > 0 ? { id: { in: input.doctorIds } } : {}),
    },
    select: { id: true },
  });

  if (doctors.length === 0) {
    throw new AppError(404, 'DOCTOR_NOT_FOUND', 'No active doctors matched for closure');
  }

  await prisma.$transaction(async (tx) => {
    for (const doctor of doctors) {
      for (const dateStr of input.dates) {
        await tx.scheduleException.upsert({
          where: { doctorId_date: { doctorId: doctor.id, date: toDbDate(dateStr) } },
          create: {
            doctorId: doctor.id,
            date: toDbDate(dateStr),
            kind: 'off',
            note: input.note ?? 'Clinic holiday closure',
            approvalStatus: 'approved',
            requestedByUserId: actorUserId,
          },
          update: {
            kind: 'off',
            startTime: null,
            endTime: null,
            note: input.note ?? 'Clinic holiday closure',
            approvalStatus: 'approved',
            requestedByUserId: actorUserId,
          },
        });
      }
    }

    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'BULK_CLOSURE_APPLIED',
      entityType: 'clinic',
      entityId: clinicId,
      metadata: { doctorCount: doctors.length, dates: input.dates, note: input.note },
    });
  });

  for (const d of doctors) {
    invalidateDoctorScheduleCache(d.id);
  }

  return {
    affectedDoctors: doctors.length,
    datesClosed: input.dates.length,
    totalExceptionsSaved: doctors.length * input.dates.length,
  };
}
