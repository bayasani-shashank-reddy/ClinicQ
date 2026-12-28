import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import type {
  OtpVerifyInput,
  Role,
  StaffLoginInput,
  StaffPermission,
  UpdatePatientPreferencesInput,
} from '@clinicq/shared';
import { prisma } from '../../config/db.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { isRedisAvailable, redis } from '../../config/redis.js';
import { createOtpProvider } from '../../jobs/providers/index.js';
import { enqueueOtpMessage, removeScheduledReminders } from '../../jobs/queues.js';
import { resolveStaffPermissions } from '../../middleware/requirePermission.js';
import { AppError } from '../../utils/AppError.js';
import { recordAuditLog } from '../../utils/audit.js';
import { withSerializableRetry } from '../../utils/dbRetry.js';

interface OtpRecord {
  hash: string;
  attempts: number;
}

export interface AuthDoctorProfile {
  id: string;
  specialization: string;
  slotMinutes: number;
}

export interface SessionMeta {
  userAgent?: string;
  ipAddress?: string;
}

export interface AuthTokenBundle {
  accessToken: string;
  refreshToken: string;
  user: {
    id: string;
    role: Role;
    name: string;
    phone: string;
    email: string | null;
    clinicId: string | null;
    permissions: Partial<Record<StaffPermission, boolean>>;
    doctorProfile: AuthDoctorProfile | null;
  };
}

interface RefreshPayload {
  sub: string;
  jti: string;
  type: 'refresh';
}

function hashOtp(phone: string, otp: string): string {
  const secret = env.OTP_SECRET ?? env.JWT_ACCESS_SECRET;
  return crypto.createHmac('sha256', secret).update(`${phone}:${otp}`).digest('hex');
}

function signAccessToken(user: {
  id: string;
  role: Role;
  clinicId: string | null;
  permissions: Partial<Record<StaffPermission, boolean>>;
}): string {
  return jwt.sign(
    {
      sub: user.id,
      role: user.role,
      clinicId: user.clinicId,
      permissions: user.permissions,
      type: 'access',
    },
    env.JWT_ACCESS_SECRET,
    { expiresIn: env.JWT_ACCESS_TTL as jwt.SignOptions['expiresIn'] },
  );
}

async function issueSession(
  user: {
    id: string;
    role: Role;
    name: string;
    phone: string;
    email: string | null;
    clinicId: string | null;
    permissions?: unknown;
    doctorProfile?: AuthDoctorProfile | null;
  },
  meta?: SessionMeta,
): Promise<AuthTokenBundle> {
  const resolvedPermissions = resolveStaffPermissions(user.role, user.permissions);
  const jti = crypto.randomUUID();
  const refreshTtlSeconds = env.JWT_REFRESH_TTL_DAYS * 24 * 60 * 60;
  const expiresAt = new Date(Date.now() + refreshTtlSeconds * 1000);

  const refreshToken = jwt.sign({ sub: user.id, jti, type: 'refresh' }, env.JWT_REFRESH_SECRET, {
    expiresIn: refreshTtlSeconds,
  });

  await prisma.userSession.create({
    data: {
      userId: user.id,
      jti,
      userAgent: meta?.userAgent?.slice(0, 200) ?? null,
      ipAddress: meta?.ipAddress?.slice(0, 64) ?? null,
      revokedAt: null,
      expiresAt,
    },
  });

  if (isRedisAvailable()) {
    try {
      const sessionKey = `refresh:${user.id}:${jti}`;
      const userSetKey = `user_sessions:${user.id}`;
      await redis
        .multi()
        .set(sessionKey, '1', 'EX', refreshTtlSeconds)
        .sadd(userSetKey, jti)
        .expire(userSetKey, refreshTtlSeconds)
        .exec();
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err), userId: user.id },
        'Failed to store refresh session in Redis; Postgres session remains active',
      );
    }
  }

  return {
    accessToken: signAccessToken({
      id: user.id,
      role: user.role,
      clinicId: user.clinicId,
      permissions: resolvedPermissions,
    }),
    refreshToken,
    user: {
      id: user.id,
      role: user.role,
      name: user.name,
      phone: user.phone,
      email: user.email,
      clinicId: user.clinicId,
      permissions: resolvedPermissions,
      doctorProfile: user.doctorProfile ?? null,
    },
  };
}

/**
 * Generates an OTP and persists it cleanly:
 * - Stores in Redis when healthy, AND always writes to Postgres `otp_challenges`
 *   so verification succeeds seamlessly even if Redis goes down mid-flow.
 */
export async function requestPatientOtp(
  phone: string,
): Promise<{ expiresInSeconds: number; deliveryChannel: 'whatsapp' | 'sms' | 'mock' }> {
  // Demo mode (off by default): skip external SMS/WhatsApp provider; patient enters DEMO_PATIENT_CODE
  if (env.DEMO_MODE && env.DEMO_PATIENT_CODE) {
    return { expiresInSeconds: env.OTP_TTL_SECONDS, deliveryChannel: 'mock' };
  }

  const cooldownKey = `otp_cooldown:${phone}`;
  const cooldownSeconds = env.OTP_RESEND_COOLDOWN_SECONDS;

  if (cooldownSeconds > 0) {
    if (isRedisAvailable()) {
      const activeCooldown = await redis.ttl(cooldownKey).catch(() => -2);
      if (activeCooldown > 0) {
        throw new AppError(
          429,
          'OTP_RESEND_COOLDOWN',
          `Please wait ${activeCooldown} seconds before requesting a new OTP`,
        );
      }
    } else {
      const existingChallenge = await prisma.otpChallenge.findUnique({ where: { phone } });
      if (
        existingChallenge &&
        existingChallenge.expiresAt.getTime() > Date.now() &&
        Date.now() - existingChallenge.createdAt.getTime() < cooldownSeconds * 1000
      ) {
        const waitSec = Math.ceil(
          (cooldownSeconds * 1000 - (Date.now() - existingChallenge.createdAt.getTime())) / 1000,
        );
        throw new AppError(
          429,
          'OTP_RESEND_COOLDOWN',
          `Please wait ${waitSec} seconds before requesting a new OTP`,
        );
      }
    }
  }

  // Enumeration protection: if staff phone is supplied, return identical shape without issuing OTP
  const existingStaff = await prisma.user.findUnique({
    where: { phone },
    select: { role: true, deletedAt: true },
  });
  const deliveryChannel: 'whatsapp' | 'sms' | 'mock' =
    env.MESSAGING_PROVIDER === 'mock'
      ? 'mock'
      : env.OTP_DELIVERY_CHANNEL === 'sms'
        ? 'sms'
        : env.OTP_DELIVERY_CHANNEL === 'whatsapp' || env.MESSAGING_PROVIDER === 'whatsapp'
          ? 'whatsapp'
          : 'sms';

  if (existingStaff && existingStaff.role !== 'patient' && !existingStaff.deletedAt) {
    return { expiresInSeconds: env.OTP_TTL_SECONDS, deliveryChannel };
  }

  const otp = String(crypto.randomInt(100000, 1000000));
  const otpHash = hashOtp(phone, otp);
  const record: OtpRecord = {
    hash: otpHash,
    attempts: 0,
  };

  const ttlMinutes = Math.ceil(env.OTP_TTL_SECONDS / 60);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + env.OTP_TTL_SECONDS * 1000);

  await prisma.otpChallenge.upsert({
    where: { phone },
    create: { phone, otpHash, attempts: 0, expiresAt, createdAt: now },
    update: { otpHash, attempts: 0, expiresAt, createdAt: now },
  });

  if (isRedisAvailable()) {
    try {
      const multi = redis
        .multi()
        .set(`otp:${phone}`, JSON.stringify(record), 'EX', env.OTP_TTL_SECONDS)
        .del(`otp_attempts:${phone}`);
      if (cooldownSeconds > 0) {
        multi.set(cooldownKey, '1', 'EX', cooldownSeconds);
      }
      await multi.exec();
    } catch (err) {
      // Remove any stale OTP key so verification falls back cleanly to the fresh Postgres row
      await redis.del(`otp:${phone}`, `otp_attempts:${phone}`).catch(() => undefined);
      logger.warn(
        { err: err instanceof Error ? err.message : String(err), phone },
        'Redis OTP cache write failed; using Postgres otp_challenges fallback',
      );
    }
  }

  const enqueued = await enqueueOtpMessage(phone, otp, ttlMinutes);
  if (!enqueued) {
    const resolved = createOtpProvider();
    try {
      await resolved.primary.send(phone, 'otp', { otp, ttlMinutes });
    } catch (err) {
      if (resolved.fallback) {
        try {
          await resolved.fallback.send(phone, 'otp', { otp, ttlMinutes });
        } catch (fallbackErr) {
          logger.error(
            { err: fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr) },
            'Direct OTP primary and SMS fallback delivery both failed',
          );
          throw new AppError(
            503,
            'OTP_DELIVERY_FAILED',
            'Unable to deliver OTP via WhatsApp or SMS',
          );
        }
      } else {
        logger.error(
          { err: err instanceof Error ? err.message : String(err) },
          'Direct OTP delivery failed',
        );
        throw new AppError(503, 'OTP_DELIVERY_FAILED', 'Unable to deliver OTP');
      }
    }
  }

  return { expiresInSeconds: env.OTP_TTL_SECONDS, deliveryChannel };
}

export async function verifyPatientOtp(
  input: OtpVerifyInput,
  meta?: SessionMeta,
): Promise<AuthTokenBundle> {
  const isDemoModeActive = Boolean(env.DEMO_MODE && env.DEMO_PATIENT_CODE);
  if (isDemoModeActive) {
    const expectedCode = Buffer.from(env.DEMO_PATIENT_CODE!, 'utf8');
    const actualCode = Buffer.from(input.otp.trim(), 'utf8');
    const demoMatches =
      expectedCode.length === actualCode.length && crypto.timingSafeEqual(expectedCode, actualCode);
    if (!demoMatches) {
      throw new AppError(401, 'INVALID_OTP', 'Invalid demo access code');
    }
    const existing = await prisma.user.findUnique({ where: { phone: input.phone } });
    if (existing && existing.role !== 'patient') {
      throw new AppError(
        403,
        'STAFF_USE_PASSWORD_LOGIN',
        'Staff members must sign in with email and password',
      );
    }
    let patient = existing;
    if (!patient) {
      if (!input.name || input.consentAccepted !== true) {
        throw new AppError(
          422,
          'ONBOARDING_REQUIRED',
          'Please enter your name and accept the DPDP privacy consent to continue',
        );
      }
      patient = await prisma.user.create({
        data: {
          role: 'patient',
          name: input.name.trim(),
          phone: input.phone,
          consentAcceptedAt: new Date(),
        },
      });
    } else if (patient.deletedAt) {
      if (!input.name || input.consentAccepted !== true) {
        throw new AppError(
          422,
          'ONBOARDING_REQUIRED',
          'Please enter your name and accept the DPDP privacy consent to continue',
        );
      }
      patient = await prisma.user.update({
        where: { id: patient.id },
        data: {
          name: input.name.trim(),
          deletedAt: null,
          optedOut: false,
          consentAcceptedAt: new Date(),
        },
      });
    }
    return issueSession(patient, meta);
  }

  const key = `otp:${input.phone}`;
  const attemptsKey = `otp_attempts:${input.phone}`;
  const cooldownKey = `otp_cooldown:${input.phone}`;
  let record: OtpRecord | null = null;
  let usedRedis = false;

  const clearOtp = async () => {
    if (isRedisAvailable()) {
      await redis.del(key, attemptsKey, cooldownKey).catch(() => undefined);
    }
    await prisma.otpChallenge.deleteMany({ where: { phone: input.phone } });
  };

  if (isRedisAvailable()) {
    try {
      const raw = await redis.get(key);
      if (raw) {
        record = JSON.parse(raw) as OtpRecord;
        usedRedis = true;
      }
    } catch {
      usedRedis = false;
    }
  }

  if (!record) {
    const dbRow = await prisma.otpChallenge.findUnique({ where: { phone: input.phone } });
    if (dbRow && dbRow.expiresAt.getTime() > Date.now()) {
      record = { hash: dbRow.otpHash, attempts: dbRow.attempts };
    } else if (dbRow) {
      await prisma.otpChallenge.deleteMany({ where: { phone: input.phone } });
    }
  }

  if (!record) {
    throw new AppError(401, 'OTP_EXPIRED', 'OTP has expired or was not requested');
  }

  // Atomic attempt increment prevents TOCTOU parallel brute-force past OTP_MAX_ATTEMPTS
  let attemptCount = record.attempts + 1;
  if (usedRedis && isRedisAvailable()) {
    try {
      attemptCount = await redis.incr(attemptsKey);
      if (attemptCount === 1) {
        await redis.expire(attemptsKey, env.OTP_TTL_SECONDS);
      }
    } catch {
      attemptCount = record.attempts + 1;
    }
  } else {
    const updated = await prisma.otpChallenge.updateMany({
      where: {
        phone: input.phone,
        attempts: { lt: env.OTP_MAX_ATTEMPTS },
      },
      data: { attempts: { increment: 1 } },
    });
    if (updated.count === 0) {
      await clearOtp();
      throw new AppError(429, 'OTP_MAX_ATTEMPTS', 'Maximum OTP verification attempts exceeded');
    }
  }

  if (attemptCount > env.OTP_MAX_ATTEMPTS) {
    await clearOtp();
    throw new AppError(429, 'OTP_MAX_ATTEMPTS', 'Maximum OTP verification attempts exceeded');
  }

  const expectedBuf = Buffer.from(record.hash, 'hex');
  const actualBuf = Buffer.from(hashOtp(input.phone, input.otp), 'hex');
  const matches =
    expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);

  if (!matches) {
    if (attemptCount >= env.OTP_MAX_ATTEMPTS) {
      await clearOtp();
      throw new AppError(429, 'OTP_MAX_ATTEMPTS', 'Maximum OTP verification attempts exceeded');
    }
    if (usedRedis) {
      await prisma.otpChallenge
        .updateMany({
          where: { phone: input.phone },
          data: { attempts: attemptCount },
        })
        .catch(() => undefined);
    }
    throw new AppError(401, 'INVALID_OTP', 'Invalid OTP code');
  }

  const existing = await prisma.user.findUnique({
    where: { phone: input.phone },
  });

  if (existing && existing.role !== 'patient') {
    await clearOtp();
    throw new AppError(
      403,
      'STAFF_USE_PASSWORD_LOGIN',
      'Staff members must sign in with email and password',
    );
  }

  let patient = existing;
  if (!patient) {
    if (!input.name || input.consentAccepted !== true) {
      // Allow immediate onboarding completion without consuming the OTP when details are valid
      if (usedRedis && isRedisAvailable()) {
        await redis.decr(attemptsKey).catch(() => undefined);
      } else {
        await prisma.otpChallenge
          .updateMany({
            where: { phone: input.phone, attempts: { gt: 0 } },
            data: { attempts: { decrement: 1 } },
          })
          .catch(() => undefined);
      }
      throw new AppError(
        422,
        'ONBOARDING_REQUIRED',
        'Please enter your name and accept the DPDP privacy consent to continue',
      );
    }
    await clearOtp();
    patient = await prisma.user.create({
      data: {
        role: 'patient',
        name: input.name,
        phone: input.phone,
        consentAcceptedAt: new Date(),
      },
    });
  } else {
    await clearOtp();
    if (patient.deletedAt) {
      throw new AppError(403, 'ACCOUNT_DISABLED', 'This account has been deactivated');
    }
    if (input.name || input.consentAccepted === true) {
      patient = await prisma.user.update({
        where: { id: patient.id },
        data: {
          ...(input.name ? { name: input.name } : {}),
          ...(input.consentAccepted === true && !patient.consentAcceptedAt
            ? { consentAcceptedAt: new Date() }
            : {}),
        },
      });
    }
  }

  return issueSession(
    {
      id: patient.id,
      role: patient.role,
      name: patient.name,
      phone: patient.phone,
      email: patient.email,
      clinicId: patient.clinicId,
    },
    meta,
  );
}

export async function loginStaff(
  input: StaffLoginInput,
  meta?: SessionMeta,
): Promise<AuthTokenBundle> {
  const user = await prisma.user.findFirst({
    where: { email: input.email },
    include: {
      doctorProfile: {
        select: { id: true, specialization: true, slotMinutes: true },
      },
    },
  });

  if (!user || user.deletedAt || user.role === 'patient' || !user.passwordHash) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const validPassword = await bcrypt.compare(input.password, user.passwordHash);
  if (!validPassword) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  return issueSession(
    {
      id: user.id,
      role: user.role,
      name: user.name,
      phone: user.phone,
      email: user.email,
      clinicId: user.clinicId,
      permissions: user.permissions,
      doctorProfile: user.doctorProfile,
    },
    meta,
  );
}

export async function refreshAuthSession(
  refreshToken: string | undefined,
  meta?: SessionMeta,
): Promise<AuthTokenBundle> {
  if (!refreshToken) {
    throw new AppError(401, 'REFRESH_MISSING', 'Refresh token is missing');
  }

  let decoded: RefreshPayload;
  try {
    decoded = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET) as RefreshPayload;
  } catch {
    throw new AppError(401, 'REFRESH_INVALID', 'Refresh token expired or invalid');
  }

  if (decoded.type !== 'refresh' || !decoded.sub || !decoded.jti) {
    throw new AppError(401, 'REFRESH_INVALID', 'Invalid refresh token');
  }

  // Enforce revocation strictly via Postgres UserSession + atomic Redis check (fail closed)
  const dbSession = await prisma.userSession.findUnique({ where: { jti: decoded.jti } });
  if (!dbSession || dbSession.revokedAt !== null || dbSession.expiresAt.getTime() <= Date.now()) {
    throw new AppError(401, 'REFRESH_REVOKED', 'Session has been revoked or expired');
  }

  if (isRedisAvailable()) {
    try {
      const sessionKey = `refresh:${decoded.sub}:${decoded.jti}`;
      const deletedCount = await redis.del(sessionKey);
      if (deletedCount !== 1) {
        throw new AppError(401, 'REFRESH_REVOKED', 'Session has been revoked');
      }
      await redis.srem(`user_sessions:${decoded.sub}`, decoded.jti);
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'Redis unavailable during refresh check; enforcing Postgres single-use claim',
      );
    }
  }

  const claimedSession = await prisma.userSession.updateMany({
    where: {
      id: dbSession.id,
      OR: [{ revokedAt: null }, { revokedAt: { isSet: false } }],
    },
    data: { revokedAt: new Date(), lastUsedAt: new Date() },
  });
  if (claimedSession.count !== 1) {
    throw new AppError(401, 'REFRESH_REVOKED', 'Session refresh already consumed');
  }

  const user = await prisma.user.findUnique({
    where: { id: decoded.sub },
    include: {
      doctorProfile: {
        select: { id: true, specialization: true, slotMinutes: true },
      },
    },
  });
  if (!user || user.deletedAt) {
    throw new AppError(401, 'USER_NOT_FOUND', 'User account is no longer active');
  }

  return issueSession(
    {
      id: user.id,
      role: user.role,
      name: user.name,
      phone: user.phone,
      email: user.email,
      clinicId: user.clinicId,
      permissions: user.permissions,
      doctorProfile: user.doctorProfile,
    },
    meta,
  );
}

export async function logoutSession(refreshToken: string | undefined): Promise<void> {
  if (!refreshToken) return;
  try {
    const decoded = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET) as RefreshPayload;
    if (decoded.sub && decoded.jti) {
      await prisma.userSession
        .updateMany({
          where: {
            jti: decoded.jti,
            OR: [{ revokedAt: null }, { revokedAt: { isSet: false } }],
          },
          data: { revokedAt: new Date() },
        })
        .catch(() => undefined);
      if (isRedisAvailable()) {
        await redis.del(`refresh:${decoded.sub}:${decoded.jti}`).catch(() => undefined);
        await redis.srem(`user_sessions:${decoded.sub}`, decoded.jti).catch(() => undefined);
      }
    }
  } catch {
    // Ignore expired/invalid refresh tokens during logout
  }
}

export async function getCurrentUser(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      role: true,
      name: true,
      phone: true,
      email: true,
      clinicId: true,
      permissions: true,
      preferredLocale: true,
      quietHoursStart: true,
      quietHoursEnd: true,
      consentAcceptedAt: true,
      optedOut: true,
      deletedAt: true,
      doctorProfile: {
        select: { id: true, specialization: true, slotMinutes: true },
      },
    },
  });
  if (!user || user.deletedAt) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }
  return {
    ...user,
    permissions: resolveStaffPermissions(user.role, user.permissions),
  };
}

export async function listUserSessions(userId: string) {
  const sessions = await prisma.userSession.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'desc' }],
    take: 20,
    select: {
      id: true,
      userAgent: true,
      ipAddress: true,
      lastUsedAt: true,
      expiresAt: true,
      revokedAt: true,
      createdAt: true,
    },
  });
  return sessions.map((s) => ({
    ...s,
    isActive: s.revokedAt === null && s.expiresAt.getTime() > Date.now(),
  }));
}

export async function revokeUserSession(userId: string, sessionId: string) {
  const session = await prisma.userSession.findFirst({
    where: { id: sessionId, userId },
  });
  if (!session) {
    throw new AppError(404, 'SESSION_NOT_FOUND', 'Session not found');
  }

  if (!session.revokedAt) {
    await prisma.userSession.update({
      where: { id: session.id },
      data: { revokedAt: new Date() },
    });
  }

  if (isRedisAvailable()) {
    await redis.del(`refresh:${userId}:${session.jti}`).catch(() => undefined);
    await redis.srem(`user_sessions:${userId}`, session.jti).catch(() => undefined);
  }

  return { revoked: true };
}

export async function updateMyProfileAndPreferences(
  userId: string,
  input: UpdatePatientPreferencesInput,
) {
  const existing = await prisma.user.findUnique({ where: { id: userId } });
  if (!existing || existing.deletedAt) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }

  const updated = await prisma.user.update({
    where: { id: userId },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.optedOut !== undefined ? { optedOut: input.optedOut } : {}),
      ...(input.preferredLocale !== undefined ? { preferredLocale: input.preferredLocale } : {}),
      ...(input.quietHoursStart !== undefined ? { quietHoursStart: input.quietHoursStart } : {}),
      ...(input.quietHoursEnd !== undefined ? { quietHoursEnd: input.quietHoursEnd } : {}),
    },
    select: {
      id: true,
      name: true,
      phone: true,
      preferredLocale: true,
      quietHoursStart: true,
      quietHoursEnd: true,
      optedOut: true,
    },
  });

  if (existing.clinicId) {
    await recordAuditLog(prisma, {
      clinicId: existing.clinicId,
      actorUserId: userId,
      action: 'USER_PREFERENCES_UPDATED',
      entityType: 'user',
      entityId: userId,
    }).catch(() => undefined);
  }

  return updated;
}

export async function exportMyPatientData(patientId: string) {
  const user = await prisma.user.findUnique({
    where: { id: patientId },
    select: {
      id: true,
      role: true,
      name: true,
      phone: true,
      preferredLocale: true,
      quietHoursStart: true,
      quietHoursEnd: true,
      consentAcceptedAt: true,
      optedOut: true,
      createdAt: true,
    },
  });
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }

  const [appointments, waitlist, feedback] = await Promise.all([
    prisma.appointment.findMany({
      where: { patientId },
      orderBy: { slotStart: 'desc' },
      select: {
        id: true,
        refCode: true,
        visitDate: true,
        slotStart: true,
        slotEnd: true,
        tokenNo: true,
        status: true,
        source: true,
        clinic: { select: { name: true } },
        doctor: { select: { specialization: true, user: { select: { name: true } } } },
        notifications: {
          select: { type: true, channel: true, status: true, sentAt: true, createdAt: true },
        },
      },
    }),
    prisma.appointmentWaitlist.findMany({
      where: { patientId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, visitDate: true, status: true, createdAt: true },
    }),
    prisma.patientFeedback.findMany({
      where: { patientId },
      select: { appointmentId: true, rating: true, comment: true, createdAt: true },
    }),
  ]);

  return {
    exportedAt: new Date().toISOString(),
    profile: user,
    appointments,
    waitlist,
    feedback,
  };
}

/**
 * DPDP Act "Delete my data":
 * 1. Cancels all future `booked` appointments so slots are freed for others.
 * 2. Marks pending notifications/outbox for cancelled appointments as skipped.
 * 3. Anonymizes PII on the user row while retaining anonymized statistics.
 * 4. Revokes all active refresh sessions in Postgres + Redis.
 */
export async function deleteMyPatientData(
  patientId: string,
): Promise<{ cancelledBookings: number }> {
  const now = new Date();

  const cancelledIds = await withSerializableRetry(() => prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: patientId } });
    if (!user || user.deletedAt) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
    }
    if (user.role !== 'patient') {
      throw new AppError(403, 'FORBIDDEN', 'Only patients can self-delete personal data');
    }

    const futureBooked = await tx.appointment.findMany({
      where: {
        patientId,
        status: 'booked',
        slotStart: { gt: now },
      },
      select: { id: true },
    });

    const ids = futureBooked.map((a) => a.id);
    if (ids.length > 0) {
      await tx.appointment.updateMany({
        where: { id: { in: ids } },
        data: {
          status: 'cancelled',
          cancelReason: 'Deleted by patient (DPDP Act)',
        },
      });
      await tx.notification.updateMany({
        where: { appointmentId: { in: ids }, status: 'pending' },
        data: { status: 'skipped', error: 'Patient data deleted' },
      });
      await tx.notificationOutbox.updateMany({
        where: { appointmentId: { in: ids }, status: { in: ['pending', 'enqueued'] } },
        data: { status: 'skipped', lastError: 'Patient data deleted' },
      });
    }

    await tx.appointmentWaitlist.updateMany({
      where: { patientId, status: { in: ['waiting', 'offered'] } },
      data: { status: 'cancelled' },
    });

    // Scrub dependent free-text / notification payload PII across historical rows while keeping anonymous aggregates
    await tx.appointment.updateMany({
      where: { patientId },
      data: { adminNote: null },
    });
    await tx.patientFeedback.updateMany({
      where: { patientId },
      data: { comment: null },
    });
    await tx.notificationOutbox.updateMany({
      where: { patientId },
      data: { payload: {} },
    });

    await tx.userSession.updateMany({
      where: {
        userId: patientId,
        OR: [{ revokedAt: null }, { revokedAt: { isSet: false } }],
      },
      data: { revokedAt: now },
    });

    await tx.user.update({
      where: { id: patientId },
      data: {
        name: 'Deleted Patient',
        phone: `deleted-${patientId}`,
        email: null,
        optedOut: true,
        deletedAt: now,
      },
    });

    return ids;
  }));

  await Promise.all(cancelledIds.map((id) => removeScheduledReminders(id)));

  if (isRedisAvailable()) {
    try {
      const userSetKey = `user_sessions:${patientId}`;
      const jtis = await redis.smembers(userSetKey);
      if (jtis.length > 0) {
        const keys = jtis.map((j) => `refresh:${patientId}:${j}`);
        await redis.del(...keys, userSetKey);
      } else {
        await redis.del(userSetKey);
      }
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err), patientId },
        'Failed to clear Redis sessions during DPDP delete',
      );
    }
  }

  return { cancelledBookings: cancelledIds.length };
}
