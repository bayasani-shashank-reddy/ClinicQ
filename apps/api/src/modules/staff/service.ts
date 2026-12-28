import bcrypt from 'bcrypt';
import type { CreateStaffMemberInput, UpdateStaffMemberInput } from '@clinicq/shared';
import { prisma } from '../../config/db.js';
import { resolveStaffPermissions } from '../../middleware/requirePermission.js';
import { AppError, isPrismaUniqueViolation } from '../../utils/AppError.js';
import { recordAuditLog } from '../../utils/audit.js';

export async function listStaffForClinic(clinicId: string) {
  const users = await prisma.user.findMany({
    where: {
      clinicId,
      role: { in: ['receptionist', 'admin'] },
    },
    orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      role: true,
      permissions: true,
      deletedAt: true,
      createdAt: true,
    },
  });

  return users.map((u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    phone: u.phone,
    role: u.role,
    permissions: resolveStaffPermissions(u.role, u.permissions),
    isActive: u.deletedAt === null,
    createdAt: u.createdAt.toISOString(),
  }));
}

export async function createStaffMemberForClinic(
  clinicId: string,
  actorUserId: string,
  input: CreateStaffMemberInput,
) {
  const passwordHash = await bcrypt.hash(input.password, 10);

  try {
    return await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          clinicId,
          role: input.role,
          name: input.name,
          email: input.email.toLowerCase(),
          phone: input.phone,
          passwordHash,
          permissions: input.permissions ?? {},
          consentAcceptedAt: new Date(),
        },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          role: true,
          permissions: true,
          deletedAt: true,
          createdAt: true,
        },
      });

      await recordAuditLog(tx, {
        clinicId,
        actorUserId,
        action: 'STAFF_CREATED',
        entityType: 'user',
        entityId: created.id,
        metadata: { role: created.role, email: created.email },
      });

      return {
        id: created.id,
        name: created.name,
        email: created.email,
        phone: created.phone,
        role: created.role,
        permissions: resolveStaffPermissions(created.role, created.permissions),
        isActive: created.deletedAt === null,
        createdAt: created.createdAt.toISOString(),
      };
    });
  } catch (err) {
    if (isPrismaUniqueViolation(err)) {
      throw new AppError(409, 'DUPLICATE_USER', 'A user with this email or phone already exists');
    }
    throw err;
  }
}

export async function updateStaffMemberForClinic(
  clinicId: string,
  actorUserId: string,
  staffUserId: string,
  input: UpdateStaffMemberInput,
) {
  if (staffUserId === actorUserId && input.isActive === false) {
    throw new AppError(
      409,
      'CANNOT_DEACTIVATE_SELF',
      'You cannot deactivate your own admin account',
    );
  }

  return prisma.$transaction(async (tx) => {
    const existing = await tx.user.findFirst({
      where: {
        id: staffUserId,
        clinicId,
        role: { in: ['receptionist', 'admin'] },
      },
    });
    if (!existing) {
      throw new AppError(404, 'STAFF_NOT_FOUND', 'Staff member not found in your clinic');
    }

    const mergedPermissions =
      input.permissions !== undefined
        ? {
            ...((existing.permissions as Record<string, unknown> | null) ?? {}),
            ...input.permissions,
          }
        : undefined;

    const updated = await tx.user.update({
      where: { id: existing.id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.role !== undefined ? { role: input.role } : {}),
        ...(mergedPermissions !== undefined ? { permissions: mergedPermissions } : {}),
        ...(input.isActive !== undefined ? { deletedAt: input.isActive ? null : new Date() } : {}),
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        role: true,
        permissions: true,
        deletedAt: true,
        createdAt: true,
      },
    });

    if (input.isActive === false) {
      await tx.userSession.updateMany({
        where: {
          userId: updated.id,
          OR: [{ revokedAt: null }, { revokedAt: { isSet: false } }],
        },
        data: { revokedAt: new Date() },
      });
    }

    await recordAuditLog(tx, {
      clinicId,
      actorUserId,
      action: 'STAFF_UPDATED',
      entityType: 'user',
      entityId: updated.id,
      metadata: { ...input },
    });

    return {
      id: updated.id,
      name: updated.name,
      email: updated.email,
      phone: updated.phone,
      role: updated.role,
      permissions: resolveStaffPermissions(updated.role, updated.permissions),
      isActive: updated.deletedAt === null,
      createdAt: updated.createdAt.toISOString(),
    };
  });
}
