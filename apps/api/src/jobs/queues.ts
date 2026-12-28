import { Queue } from 'bullmq';
import type { NotificationType } from '@clinicq/shared';
import { createBullRedisConnection, isRedisAvailable } from '../config/redis.js';
import { logger } from '../config/logger.js';

export const MESSAGES_QUEUE_NAME = 'clinicq-messages';
export const REMINDERS_QUEUE_NAME = 'clinicq-reminders';
export const MAINTENANCE_QUEUE_NAME = 'clinicq-maintenance';
export const RECOVERY_QUEUE_NAME = 'clinicq-recovery';
export const DLQ_QUEUE_NAME = 'clinicq-dlq';

export interface NotificationJobData {
  notificationId: string;
  outboxId?: string;
  appointmentId: string;
  type: NotificationType;
}

export interface OtpJobData {
  type: 'otp';
  phone: string;
  otp: string;
  ttlMinutes: number;
}

export interface DlqJobData {
  notificationId: string;
  outboxId?: string;
  appointmentId: string;
  type: NotificationType;
  error: string;
  failedAt: string;
}

export type MessageQueueJobData = NotificationJobData | OtpJobData;

let queueConnection: ReturnType<typeof createBullRedisConnection> | null = null;
let messagesQueue: Queue<MessageQueueJobData> | null = null;
let remindersQueue: Queue<NotificationJobData> | null = null;
let maintenanceQueue: Queue<Record<string, never>> | null = null;
let recoveryQueue: Queue<Record<string, never>> | null = null;
let dlqQueue: Queue<DlqJobData> | null = null;

/**
 * Deterministic job IDs prevent duplicate sends across retries or worker restarts.
 * Repeatable types (delay_notice, waitlist_offer) include notificationId so multiple
 * delay broadcasts or waitlist offers never collide with an earlier completed job.
 */
export function buildNotificationJobId(
  appointmentId: string,
  type: NotificationType,
  notificationId?: string,
): string {
  const tag = type.replaceAll('_', '-');
  if (
    notificationId &&
    (type === 'delay_notice' ||
      type === 'waitlist_offer' ||
      type === 'cancellation' ||
      type === 'reschedule')
  ) {
    return `${appointmentId}__${tag}__${notificationId}`;
  }
  return `${appointmentId}__${tag}`;
}

export function getQueues() {
  if (!queueConnection) {
    queueConnection = createBullRedisConnection();
    const defaultJobOptions = {
      attempts: 5,
      backoff: { type: 'exponential' as const, delay: 2000 },
      removeOnComplete: 500,
      removeOnFail: 500,
    };
    messagesQueue = new Queue<MessageQueueJobData>(MESSAGES_QUEUE_NAME, {
      connection: queueConnection,
      defaultJobOptions,
    });
    remindersQueue = new Queue<NotificationJobData>(REMINDERS_QUEUE_NAME, {
      connection: queueConnection,
      defaultJobOptions,
    });
    maintenanceQueue = new Queue<Record<string, never>>(MAINTENANCE_QUEUE_NAME, {
      connection: queueConnection,
    });
    recoveryQueue = new Queue<Record<string, never>>(RECOVERY_QUEUE_NAME, {
      connection: queueConnection,
    });
    dlqQueue = new Queue<DlqJobData>(DLQ_QUEUE_NAME, {
      connection: queueConnection,
      defaultJobOptions: {
        removeOnComplete: 500,
        removeOnFail: 500,
      },
    });
  }

  return {
    messagesQueue: messagesQueue!,
    remindersQueue: remindersQueue!,
    maintenanceQueue: maintenanceQueue!,
    recoveryQueue: recoveryQueue!,
    dlqQueue: dlqQueue!,
  };
}

export async function enqueueOtpMessage(
  phone: string,
  otp: string,
  ttlMinutes: number,
): Promise<boolean> {
  if (!isRedisAvailable()) {
    logger.warn({ phone }, 'Redis unavailable; cannot enqueue OTP job');
    return false;
  }

  try {
    const { messagesQueue: msgs } = getQueues();
    await msgs.add(
      'otp',
      { type: 'otp', phone, otp, ttlMinutes },
      {
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: 500,
        removeOnFail: 500,
      },
    );
    return true;
  } catch (err) {
    logger.warn(
      {
        err: err instanceof Error ? err.message : String(err),
        phone,
      },
      'Failed to enqueue BullMQ OTP job',
    );
    return false;
  }
}

export async function removeNotificationJob(
  appointmentId: string,
  type: NotificationType,
  notificationId?: string,
): Promise<void> {
  if (!isRedisAvailable()) return;
  try {
    const { messagesQueue: msgs, remindersQueue: rems } = getQueues();
    const targetQueue = type === 'reminder_24h' || type === 'reminder_2h' ? rems : msgs;
    const jobId = buildNotificationJobId(appointmentId, type, notificationId);
    const existing = await targetQueue.getJob(jobId);
    if (existing) {
      await existing.remove().catch(() => undefined);
    }
  } catch {
    // Ignore non-fatal cleanup errors
  }
}

export async function enqueueNotificationJob(
  data: NotificationJobData,
  delayMs = 0,
): Promise<boolean> {
  if (!isRedisAvailable()) {
    logger.warn(
      { appointmentId: data.appointmentId, type: data.type },
      'Redis unavailable; notification outbox row retained pending in Postgres',
    );
    return false;
  }

  try {
    const { messagesQueue: msgs, remindersQueue: rems } = getQueues();
    const targetQueue = data.type === 'reminder_24h' || data.type === 'reminder_2h' ? rems : msgs;
    // Slight random jitter (0-250ms) helps prevent thundering herds across simultaneous bursts
    const jitteredDelay = delayMs > 0 ? delayMs + Math.floor(Math.random() * 250) : 0;
    const jobId = buildNotificationJobId(data.appointmentId, data.type, data.notificationId);
    await targetQueue.add(data.type, data, {
      jobId,
      delay: Math.max(0, jitteredDelay),
    });
    return true;
  } catch (err) {
    logger.warn(
      {
        err: err instanceof Error ? err.message : String(err),
        appointmentId: data.appointmentId,
        type: data.type,
      },
      'Failed to enqueue BullMQ notification job; DB pending row retained',
    );
    return false;
  }
}

export async function moveNotificationToDlq(data: DlqJobData): Promise<void> {
  if (!isRedisAvailable()) return;
  try {
    const { dlqQueue: dlq } = getQueues();
    await dlq.add('dead-letter', data, {
      jobId: `dlq__${data.notificationId}`,
    });
  } catch (err) {
    logger.warn(
      {
        err: err instanceof Error ? err.message : String(err),
        notificationId: data.notificationId,
      },
      'Failed to push notification to clinicq-dlq',
    );
  }
}

export async function removeScheduledReminders(appointmentId: string): Promise<void> {
  if (!isRedisAvailable()) return;
  try {
    const { remindersQueue: rems } = getQueues();
    const ids = [
      buildNotificationJobId(appointmentId, 'reminder_24h'),
      buildNotificationJobId(appointmentId, 'reminder_2h'),
    ];
    await Promise.all(
      ids.map(async (jobId) => {
        const job = await rems.getJob(jobId);
        if (job) {
          await job.remove();
        }
      }),
    );
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : String(err), appointmentId },
      'Failed to remove scheduled BullMQ reminder jobs',
    );
  }
}

export async function closeQueues(): Promise<void> {
  await Promise.all([
    messagesQueue?.close(),
    remindersQueue?.close(),
    maintenanceQueue?.close(),
    recoveryQueue?.close(),
    dlqQueue?.close(),
  ]);
  queueConnection?.disconnect();
  messagesQueue = null;
  remindersQueue = null;
  maintenanceQueue = null;
  recoveryQueue = null;
  dlqQueue = null;
  queueConnection = null;
}
