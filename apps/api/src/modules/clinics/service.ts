import bcrypt from 'bcrypt';
import type { Prisma } from '@prisma/client';
import type { CreateClinicOnboardingInput, UpdateClinicProfileInput } from '@clinicq/shared';
import { prisma } from '../../config/db.js';
import { env } from '../../config/env.js';
import { AppError, isPrismaUniqueViolation } from '../../utils/AppError.js';
import { recordAuditLog } from '../../utils/audit.js';

const CLINIC_DOCTORS_CACHE_TTL_MS = env.NODE_ENV === 'test' ? 0 : 5000;
type ClinicDoctorsResult = {
  clinic: { id: string; name: string; timezone: string; slug: string };
  doctors: Array<{
    id: string;
    clinicId: string;
    name: string;
    specialization: string;
    roomLabel: string | null;
    slotMinutes: number;
    avgConsultMinutes: number;
  }>;
};

const clinicDoctorsCache = new Map<string, { expiresAtMs: number; data: ClinicDoctorsResult }>();

export function invalidateClinicDoctorsCache(clinicId?: string): void {
  if (!clinicId) {
    clinicDoctorsCache.clear();
    return;
  }
  clinicDoctorsCache.delete(clinicId);
}

export async function listClinics() {
  return prisma.clinic.findMany({
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      address: true,
      phone: true,
      timezone: true,
      slug: true,
      description: true,
    },
  });
}

export async function listClinicDoctors(clinicId: string): Promise<ClinicDoctorsResult> {
  if (CLINIC_DOCTORS_CACHE_TTL_MS > 0) {
    const cached = clinicDoctorsCache.get(clinicId);
    if (cached && cached.expiresAtMs > Date.now()) {
      return cached.data;
    }
  }

  const clinic = await prisma.clinic.findUnique({
    where: { id: clinicId },
    select: { id: true, name: true, timezone: true, slug: true },
  });
  if (!clinic) {
    throw new AppError(404, 'CLINIC_NOT_FOUND', 'Clinic not found');
  }

  const doctors = await prisma.doctor.findMany({
    where: { clinicId, isActive: true },
    orderBy: { user: { name: 'asc' } },
    select: {
      id: true,
      clinicId: true,
      specialization: true,
      roomLabel: true,
      slotMinutes: true,
      avgConsultMinutes: true,
      user: {
        select: {
          name: true,
        },
      },
    },
  });

  const data: ClinicDoctorsResult = {
    clinic,
    doctors: doctors.map((d) => ({
      id: d.id,
      clinicId: d.clinicId,
      name: d.user.name,
      specialization: d.specialization,
      roomLabel: d.roomLabel,
      slotMinutes: d.slotMinutes,
      avgConsultMinutes: d.avgConsultMinutes,
    })),
  };

  if (CLINIC_DOCTORS_CACHE_TTL_MS > 0) {
    clinicDoctorsCache.set(clinicId, {
      expiresAtMs: Date.now() + CLINIC_DOCTORS_CACHE_TTL_MS,
      data,
    });
  }

  return data;
}

export async function getMyClinicProfile(clinicId: string) {
  const clinic = await prisma.clinic.findUnique({
    where: { id: clinicId },
    select: {
      id: true,
      name: true,
      address: true,
      phone: true,
      timezone: true,
      slug: true,
      description: true,
      settings: true,
      createdAt: true,
    },
  });
  if (!clinic) {
    throw new AppError(404, 'CLINIC_NOT_FOUND', 'Clinic not found');
  }
  return clinic;
}

export async function updateMyClinicProfile(
  clinicId: string,
  actorUserId: string,
  input: UpdateClinicProfileInput,
) {
  const updated = await prisma.$transaction(async (tx) => {
    const existing = await tx.clinic.findUnique({
      where: { id: clinicId },
      select: { id: true, settings: true },
    });
    if (!existing) {
      throw new AppError(404, 'CLINIC_NOT_FOUND', 'Clinic not found');
    }

    const currentSettings =
      existing.settings &&
      typeof existing.settings === 'object' &&
      !Array.isArray(existing.settings)
        ? (existing.settings as Record<string, unknown>)
        : {};
    const mergedSettings = input.settings
      ? { ...currentSettings, ...input.settings }
      : currentSettings;

    const clinic = await tx.clinic.update({
      where: { id: clinicId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.address !== undefined ? { address: input.address } : {}),
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.settings !== undefined
          ? { settings: mergedSettings as Prisma.InputJsonValue }
          : {}),
      },
      select: {
        id: true,
        name: true,
        address: true,
        phone: true,
        timezone: true,
        slug: true,
        description: true,
        settings: true,
      },
    });

    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'CLINIC_PROFILE_UPDATED',
      entityType: 'clinic',
      entityId: clinic.id,
      metadata: { fields: Object.keys(input) },
    });

    return clinic;
  });

  invalidateClinicDoctorsCache(clinicId);
  return updated;
}

export async function onboardClinic(input: CreateClinicOnboardingInput) {
  try {
    // Validate timezone identifier early using Intl
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: input.timezone });
    } catch {
      throw new AppError(400, 'INVALID_TIMEZONE', 'Invalid IANA timezone');
    }

    const passwordHash = await bcrypt.hash(input.adminPassword, 10);

    return await prisma.$transaction(async (tx) => {
      const clinic = await tx.clinic.create({
        data: {
          name: input.name,
          slug: input.slug,
          address: input.address,
          phone: input.phone,
          timezone: input.timezone,
          description: input.description ?? null,
          settings: {
            defaultGraceMinutes: 15,
            defaultFairnessPolicy: 'scheduled_first',
            autoNoShowMinutes: 30,
          },
        },
        select: {
          id: true,
          name: true,
          slug: true,
          address: true,
          phone: true,
          timezone: true,
          description: true,
          settings: true,
        },
      });

      const adminUser = await tx.user.create({
        data: {
          role: 'admin',
          name: input.adminName,
          email: input.adminEmail.toLowerCase(),
          phone: input.adminPhone,
          passwordHash,
          clinicId: clinic.id,
          consentAcceptedAt: new Date(),
        },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          role: true,
          clinicId: true,
        },
      });

      await recordAuditLog(tx, {
        clinicId: clinic.id,
        actorUserId: adminUser.id,
        action: 'CLINIC_ONBOARDED',
        entityType: 'clinic',
        entityId: clinic.id,
        metadata: { slug: clinic.slug },
      });

      return { clinic, admin: adminUser };
    });
  } catch (err) {
    if (isPrismaUniqueViolation(err)) {
      throw new AppError(
        409,
        'CLINIC_OR_USER_EXISTS',
        'A clinic with this slug or an admin user with this email/phone already exists',
      );
    }
    throw err;
  }
}
