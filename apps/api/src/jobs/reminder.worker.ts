import { Worker, type Job } from 'bullmq';
import { prisma } from '../config/db.js';
import { logger } from '../config/logger.js';
import { createBullRedisConnection } from '../config/redis.js';
import { whatsappCircuitBreaker } from '../utils/circuitBreaker.js';
import { formatVisitDateInTimezone } from '../utils/timezone.js';
import {
  createMessagingProvider,
  createOtpProvider,
  createSmsFallbackProvider,
} from './providers/index.js';
import type { MessagingProvider, MessagingTemplate } from './providers/provider.interface.js';
import {
  MESSAGES_QUEUE_NAME,
  moveNotificationToDlq,
  REMINDERS_QUEUE_NAME,
  type MessageQueueJobData,
  type NotificationJobData,
} from './queues.js';

export interface ReminderWorkerDeps {
  primaryProvider?: MessagingProvider;
  smsFallbackProvider?: MessagingProvider;
}

function mapTypeToTemplate(type: NotificationJobData['type']): MessagingTemplate {
  return type;
}

/**
 * Processes one message/notification job safely:
 * - `otp` jobs send immediately via SMS (or Mock in mock mode) without touching Postgres.
 * - Booking/reminder jobs re-check Postgres state before sending, log every attempt in
 *   `notifications` & `notification_outbox`, fall back to SMS on WhatsApp failure, and
 *   route exhausted failures into `clinicq-dlq`.
 */
export async function processNotificationJob(
  job: Pick<Job<MessageQueueJobData>, 'data' | 'attemptsMade' | 'opts'>,
  deps: ReminderWorkerDeps = {},
): Promise<{ outcome: 'sent' | 'fallback_sms' | 'skipped' }> {
  if (job.data.type === 'otp') {
    const resolved = deps.primaryProvider
      ? { primary: deps.primaryProvider, fallback: deps.smsFallbackProvider ?? null }
      : createOtpProvider();
    const otpParams = {
      otp: job.data.otp,
      ttlMinutes: job.data.ttlMinutes,
    };

    try {
      await resolved.primary.send(job.data.phone, 'otp', otpParams);
      return { outcome: 'sent' };
    } catch (primaryErr) {
      if (resolved.fallback) {
        await resolved.fallback.send(job.data.phone, 'otp', otpParams);
        return { outcome: 'fallback_sms' };
      }
      throw primaryErr;
    }
  }

  const { notificationId, type } = job.data;

  const notification = await prisma.notification.findUnique({
    where: { id: notificationId },
    include: {
      appointment: {
        include: {
          patient: true,
          clinic: true,
          doctor: { include: { user: { select: { name: true } } } },
        },
      },
    },
  });

  if (!notification) {
    return { outcome: 'skipped' };
  }

  const outboxId = job.data.outboxId ?? notification.outboxId ?? undefined;

  // Idempotency guard across worker crashes/restarts
  if (notification.status === 'sent' || notification.status === 'delivered') {
    return { outcome: 'skipped' };
  }

  const appt = notification.appointment;
  const shouldSkipTerminal =
    type === 'cancellation'
      ? false
      : type === 'reschedule'
        ? appt.status !== 'booked'
        : appt.status === 'cancelled' || appt.status === 'completed' || appt.status === 'no_show';

  if (shouldSkipTerminal) {
    await prisma.notification.update({
      where: { id: notification.id },
      data: { status: 'skipped', error: `Appointment is ${appt.status}` },
    });
    if (outboxId) {
      await prisma.notificationOutbox
        .updateMany({
          where: { id: outboxId },
          data: {
            status: 'skipped',
            lastError: `Appointment is ${appt.status}`,
            processedAt: new Date(),
          },
        })
        .catch(() => undefined);
    }
    return { outcome: 'skipped' };
  }

  if (appt.patient.optedOut || appt.patient.deletedAt !== null) {
    await prisma.notification.update({
      where: { id: notification.id },
      data: { status: 'skipped', error: 'Patient opted out or deleted' },
    });
    if (outboxId) {
      await prisma.notificationOutbox
        .updateMany({
          where: { id: outboxId },
          data: {
            status: 'skipped',
            lastError: 'Patient opted out or deleted',
            processedAt: new Date(),
          },
        })
        .catch(() => undefined);
    }
    return { outcome: 'skipped' };
  }

  const primary = deps.primaryProvider ?? createMessagingProvider();
  const smsFallback = deps.smsFallbackProvider ?? createSmsFallbackProvider();

  const attemptNumber = notification.attempts + 1;
  const maxAttempts = job.opts.attempts ?? 5;
  const template = mapTypeToTemplate(type);
  const locale = notification.locale || appt.patient.preferredLocale || 'en';
  const visitTime = new Intl.DateTimeFormat('en-IN', {
    timeZone: appt.clinic.timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(appt.slotStart);

  const customTemplate = await prisma.notificationTemplate
    .findUnique({
      where: {
        clinicId_type_locale_channel: {
          clinicId: appt.clinicId,
          type,
          locale,
          channel: primary.name === 'sms' ? 'sms' : 'whatsapp',
        },
      },
      select: { body: true, isActive: true },
    })
    .catch(() => null);

  const params = {
    patientName: appt.patient.name,
    clinicName: appt.clinic.name,
    doctorName: appt.doctor.user.name,
    tokenNo: appt.tokenNo,
    date: formatVisitDateInTimezone(appt.slotStart, appt.clinic.timezone),
    time: visitTime,
  };

  await prisma.notification
    .update({
      where: { id: notification.id },
      data: { status: 'sending' },
    })
    .catch(() => undefined);

  try {
    const result = await primary.send(appt.patient.phone, template, params, {
      locale,
      ...(customTemplate?.isActive && customTemplate.body
        ? { customBody: customTemplate.body }
        : {}),
    });
    const now = new Date();
    await prisma.notification.update({
      where: { id: notification.id },
      data: {
        channel: result.channel,
        status: 'sent',
        providerMsgId: result.providerMessageId,
        attempts: attemptNumber,
        sentAt: now,
        error: null,
      },
    });
    if (outboxId) {
      await prisma.notificationOutbox
        .updateMany({
          where: { id: outboxId },
          data: { status: 'sent', attempts: attemptNumber, processedAt: now, lastError: null },
        })
        .catch(() => undefined);
    }
    return { outcome: 'sent' };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const isFinalAttempt = job.attemptsMade + 1 >= maxAttempts;
    const circuitOpen = primary.name === 'whatsapp' && whatsappCircuitBreaker.getState() === 'OPEN';

    // WhatsApp -> SMS fallback on final failure or when WhatsApp circuit breaker is OPEN
    if (primary.name === 'whatsapp' && (isFinalAttempt || circuitOpen) && smsFallback) {
      try {
        const smsRes = await smsFallback.send(appt.patient.phone, template, params, { locale });
        const now = new Date();
        await prisma.notification.update({
          where: { id: notification.id },
          data: {
            channel: 'sms',
            status: 'sent',
            providerMsgId: smsRes.providerMessageId,
            attempts: attemptNumber,
            sentAt: now,
            error: `WhatsApp fallback (${errMsg})`,
          },
        });
        if (outboxId) {
          await prisma.notificationOutbox
            .updateMany({
              where: { id: outboxId },
              data: {
                channel: 'sms',
                status: 'sent',
                attempts: attemptNumber,
                processedAt: now,
                lastError: `WhatsApp fallback (${errMsg})`,
              },
            })
            .catch(() => undefined);
        }
        return { outcome: 'fallback_sms' };
      } catch (smsErr) {
        const smsMsg = smsErr instanceof Error ? smsErr.message : String(smsErr);
        const combinedError = `WhatsApp: ${errMsg}; SMS fallback: ${smsMsg}`;
        const deadAt = new Date();
        await prisma.notification.update({
          where: { id: notification.id },
          data: {
            status: 'failed',
            attempts: attemptNumber,
            deadLetteredAt: deadAt,
            error: combinedError,
          },
        });
        if (outboxId) {
          await prisma.notificationOutbox
            .updateMany({
              where: { id: outboxId },
              data: { status: 'dlq', attempts: attemptNumber, lastError: combinedError },
            })
            .catch(() => undefined);
        }
        await moveNotificationToDlq({
          notificationId: notification.id,
          outboxId,
          appointmentId: appt.id,
          type,
          error: combinedError,
          failedAt: deadAt.toISOString(),
        });
        throw smsErr;
      }
    }

    const deadAt = isFinalAttempt ? new Date() : null;
    await prisma.notification.update({
      where: { id: notification.id },
      data: {
        status: isFinalAttempt ? 'failed' : 'retry_scheduled',
        attempts: attemptNumber,
        ...(deadAt ? { deadLetteredAt: deadAt } : {}),
        error: errMsg,
      },
    });
    if (outboxId) {
      await prisma.notificationOutbox
        .updateMany({
          where: { id: outboxId },
          data: {
            status: isFinalAttempt ? 'dlq' : 'enqueued',
            attempts: attemptNumber,
            lastError: errMsg,
          },
        })
        .catch(() => undefined);
    }
    if (isFinalAttempt) {
      await moveNotificationToDlq({
        notificationId: notification.id,
        outboxId,
        appointmentId: appt.id,
        type,
        error: errMsg,
        failedAt: (deadAt ?? new Date()).toISOString(),
      });
    }
    throw err;
  }
}

export function startNotificationWorkers(deps: ReminderWorkerDeps = {}) {
  const conn1 = createBullRedisConnection();
  const conn2 = createBullRedisConnection();

  const messagesWorker = new Worker<MessageQueueJobData>(
    MESSAGES_QUEUE_NAME,
    async (job) => processNotificationJob(job, deps),
    { connection: conn1, concurrency: 5 },
  );

  const remindersWorker = new Worker<NotificationJobData>(
    REMINDERS_QUEUE_NAME,
    async (job) => processNotificationJob(job, deps),
    { connection: conn2, concurrency: 5 },
  );

  for (const w of [messagesWorker, remindersWorker]) {
    w.on('failed', (job, err) => {
      logger.warn(
        { jobId: job?.id, attemptsMade: job?.attemptsMade, err: err.message },
        'Notification worker job attempt failed',
      );
    });
  }

  return {
    async waitUntilReady() {
      await Promise.all([messagesWorker.waitUntilReady(), remindersWorker.waitUntilReady()]);
    },
    async close() {
      await Promise.all([messagesWorker.close(), remindersWorker.close()]);
      conn1.disconnect();
      conn2.disconnect();
    },
  };
}
