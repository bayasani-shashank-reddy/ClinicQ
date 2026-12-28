import { Worker } from 'bullmq';
import { prisma } from '../config/db.js';
import { logger } from '../config/logger.js';
import { createBullRedisConnection, isRedisAvailable, redis } from '../config/redis.js';
import { expireWaitlistOffers } from '../modules/waitlist/service.js';
import {
  buildNotificationJobId,
  getQueues,
  RECOVERY_QUEUE_NAME,
  type NotificationJobData,
} from './queues.js';

export interface RecoverySummary {
  scanned: number;
  enqueued: number;
  skipped: number;
}

async function waitForRedisReady(timeoutMs = 1500): Promise<boolean> {
  if (isRedisAvailable()) return true;
  if (redis.status !== 'connecting' && redis.status !== 'connect') {
    return false;
  }

  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve(isRedisAvailable());
    }, timeoutMs);

    const onReady = () => {
      cleanup();
      resolve(true);
    };
    const onFail = () => {
      cleanup();
      resolve(false);
    };

    const cleanup = () => {
      clearTimeout(timer);
      redis.off('ready', onReady);
      redis.off('end', onFail);
      redis.off('close', onFail);
    };

    redis.once('ready', onReady);
    redis.once('end', onFail);
    redis.once('close', onFail);
  });
}

/**
 * Recovers `pending` DB notification & outbox rows that were created while Redis was
 * unavailable or missed enqueueing, expires lapsed waitlist offers, and purges stale OTPs.
 */
export async function recoverPendingNotifications(
  now: Date = new Date(),
): Promise<RecoverySummary> {
  const pending = await prisma.notification.findMany({
    where: { status: 'pending' },
    orderBy: { scheduledFor: 'asc' },
    include: {
      appointment: {
        include: {
          patient: { select: { optedOut: true, deletedAt: true } },
        },
      },
    },
  });

  let enqueued = 0;
  let skipped = 0;
  let redisChecked = false;
  let redisOk = false;

  for (const row of pending) {
    const appt = row.appointment;

    if (appt.status === 'cancelled' || appt.status === 'completed' || appt.status === 'no_show') {
      await prisma.notification.update({
        where: { id: row.id },
        data: { status: 'skipped', error: `Appointment is ${appt.status}` },
      });
      if (row.outboxId) {
        await prisma.notificationOutbox
          .updateMany({
            where: { id: row.outboxId },
            data: { status: 'skipped', lastError: `Appointment is ${appt.status}` },
          })
          .catch(() => undefined);
      }
      skipped += 1;
      continue;
    }

    if (appt.patient.optedOut || appt.patient.deletedAt !== null) {
      await prisma.notification.update({
        where: { id: row.id },
        data: { status: 'skipped', error: 'Patient opted out or deleted' },
      });
      if (row.outboxId) {
        await prisma.notificationOutbox
          .updateMany({
            where: { id: row.outboxId },
            data: { status: 'skipped', lastError: 'Patient opted out or deleted' },
          })
          .catch(() => undefined);
      }
      skipped += 1;
      continue;
    }

    if (
      (row.type === 'reminder_24h' || row.type === 'reminder_2h') &&
      appt.slotStart.getTime() <= now.getTime()
    ) {
      await prisma.notification.update({
        where: { id: row.id },
        data: { status: 'skipped', error: 'Reminder window passed for past appointment' },
      });
      if (row.outboxId) {
        await prisma.notificationOutbox
          .updateMany({
            where: { id: row.outboxId },
            data: { status: 'skipped', lastError: 'Reminder window passed for past appointment' },
          })
          .catch(() => undefined);
      }
      skipped += 1;
      continue;
    }

    if (!redisChecked) {
      redisChecked = true;
      redisOk = await waitForRedisReady();
      if (!redisOk) {
        logger.warn(
          { remainingPending: pending.length - skipped },
          'Redis still unavailable during pending notification recovery',
        );
        break;
      }
    }

    try {
      const { messagesQueue, remindersQueue } = getQueues();
      const targetQueue =
        row.type === 'reminder_24h' || row.type === 'reminder_2h' ? remindersQueue : messagesQueue;
      const jobId = buildNotificationJobId(row.appointmentId, row.type, row.id);
      const delayMs = Math.max(0, row.scheduledFor.getTime() - now.getTime());
      const data: NotificationJobData = {
        notificationId: row.id,
        outboxId: row.outboxId ?? undefined,
        appointmentId: row.appointmentId,
        type: row.type,
      };

      const existingJob = await targetQueue.getJob(jobId);
      if (existingJob) {
        const state = await existingJob.getState();
        if (
          (state === 'completed' || state === 'failed') &&
          (!('notificationId' in existingJob.data) || existingJob.data.notificationId !== row.id)
        ) {
          await existingJob.remove();
          await targetQueue.add(row.type, data, { jobId, delay: delayMs });
          if (row.outboxId) {
            await prisma.notificationOutbox
              .updateMany({
                where: { id: row.outboxId, status: 'pending' },
                data: { status: 'enqueued' },
              })
              .catch(() => undefined);
          }
          enqueued += 1;
        }
      } else {
        await targetQueue.add(row.type, data, { jobId, delay: delayMs });
        if (row.outboxId) {
          await prisma.notificationOutbox
            .updateMany({
              where: { id: row.outboxId, status: 'pending' },
              data: { status: 'enqueued' },
            })
            .catch(() => undefined);
        }
        enqueued += 1;
      }
    } catch (err) {
      logger.warn(
        {
          err: err instanceof Error ? err.message : String(err),
          notificationId: row.id,
          appointmentId: row.appointmentId,
        },
        'Failed to re-enqueue pending notification during recovery',
      );
    }
  }

  return { scanned: pending.length, enqueued, skipped };
}

/**
 * Opt-in automatic no-show sweep: if a clinic configures `settings.autoNoShowMinutes`,
 * marks `booked` appointments past `slotStart + autoNoShowMinutes` as `no_show`
 * (respecting state transitions) and appends a `queue_events` audit record.
 */
export async function autoMarkOverdueNoShows(now: Date = new Date()): Promise<number> {
  const clinics = await prisma.clinic.findMany({
    select: { id: true, settings: true },
  });

  let marked = 0;
  for (const clinic of clinics) {
    const settings = (clinic.settings ?? {}) as { autoNoShowMinutes?: unknown };
    const minutes =
      typeof settings.autoNoShowMinutes === 'number' && settings.autoNoShowMinutes >= 10
        ? settings.autoNoShowMinutes
        : null;
    if (!minutes) continue;

    const cutoff = new Date(now.getTime() - minutes * 60_000);
    const overdue = await prisma.appointment.findMany({
      where: {
        clinicId: clinic.id,
        status: 'booked',
        slotStart: { lt: cutoff },
      },
      take: 50,
      select: { id: true, doctorId: true, visitDate: true },
    });

    for (const appt of overdue) {
      await prisma.$transaction(async (tx) => {
        const res = await tx.appointment.updateMany({
          where: { id: appt.id, status: 'booked' },
          data: { status: 'no_show', statusReason: 'auto_no_show' },
        });
        if (res.count === 1) {
          const updatedDay = await tx.doctorDay.upsert({
            where: {
              doctorId_visitDate: { doctorId: appt.doctorId, visitDate: appt.visitDate },
            },
            update: { eventSeq: { increment: 1 } },
            create: {
              doctorId: appt.doctorId,
              visitDate: appt.visitDate,
              eventSeq: 1,
            },
            select: { eventSeq: true },
          });
          await tx.queueEvent.create({
            data: {
              clinicId: clinic.id,
              doctorId: appt.doctorId,
              visitDate: appt.visitDate,
              appointmentId: appt.id,
              eventType: 'QUEUE_NO_SHOW',
              eventSeq: updatedDay.eventSeq,
              reasonCode: 'auto_no_show',
              metadata: { automated: true },
            },
          });
          marked += 1;
        }
      });
    }
  }

  return marked;
}

export async function runPeriodicMaintenanceSweep(now: Date = new Date()): Promise<void> {
  const summary = await recoverPendingNotifications(now);
  const waitlistResult = await expireWaitlistOffers(now).catch(() => ({
    expiredCount: 0,
    cascadedCount: 0,
  }));
  const autoNoShowCount = await autoMarkOverdueNoShows(now).catch(() => 0);

  // Retention cleanup: purge expired OTP challenges > 1 hour past expiry
  await prisma.otpChallenge
    .deleteMany({
      where: { expiresAt: { lt: new Date(now.getTime() - 60 * 60_000) } },
    })
    .catch(() => undefined);

  if (
    summary.enqueued > 0 ||
    summary.skipped > 0 ||
    waitlistResult.expiredCount > 0 ||
    autoNoShowCount > 0
  ) {
    logger.info(
      { ...summary, ...waitlistResult, autoNoShowCount },
      'Periodic recovery & waitlist sweep completed',
    );
  }
}

export async function startRecoveryWorker() {
  try {
    const { recoveryQueue } = getQueues();
    await recoveryQueue.upsertJobScheduler(
      'pending-notification-recovery',
      { every: 60_000 },
      { name: 'recover-pending-notifications', data: {} },
    );
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'Recovery scheduler registration failed (Redis may be down); continuing safely',
    );
  }

  const initial = await recoverPendingNotifications();
  logger.info(initial, 'Startup pending notification recovery check completed');

  const conn = createBullRedisConnection();
  const worker = new Worker(
    RECOVERY_QUEUE_NAME,
    async () => {
      await runPeriodicMaintenanceSweep();
    },
    { connection: conn, concurrency: 1 },
  );

  worker.on('failed', (job, err) => {
    logger.warn({ jobId: job?.id, err: err.message }, 'Recovery worker job failed');
  });

  return {
    async waitUntilReady() {
      await worker.waitUntilReady();
    },
    async close() {
      await worker.close();
      conn.disconnect();
    },
  };
}
