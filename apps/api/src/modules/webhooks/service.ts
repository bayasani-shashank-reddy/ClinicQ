import crypto from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { normalizeIndianPhone } from '@clinicq/shared';
import { prisma } from '../../config/db.js';
import { env } from '../../config/env.js';
import { AppError, isPrismaUniqueViolation } from '../../utils/AppError.js';
import { RetryableTransactionError, withSerializableRetry } from '../../utils/dbRetry.js';

function timingSafeHexEqual(providedHex: string, expectedHex: string): boolean {
  if (!/^[a-f0-9]+$/i.test(providedHex) || !/^[a-f0-9]+$/i.test(expectedHex)) {
    return false;
  }
  const providedBuf = Buffer.from(providedHex.toLowerCase(), 'hex');
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'hex');
  return (
    expectedBuf.length > 0 &&
    providedBuf.length === expectedBuf.length &&
    crypto.timingSafeEqual(providedBuf, expectedBuf)
  );
}

export function verifyWhatsAppSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
): void {
  const secret = env.WHATSAPP_APP_SECRET;
  if (!secret) {
    throw new AppError(500, 'WEBHOOK_SECRET_UNCONFIGURED', 'WhatsApp webhook secret is missing');
  }
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) {
    throw new AppError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Missing or malformed signature');
  }

  const providedHex = signatureHeader.slice(7);
  const expectedHex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

  if (!timingSafeHexEqual(providedHex, expectedHex)) {
    throw new AppError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Webhook HMAC signature mismatch');
  }
}

export function verifySmsWebhookAuth(
  rawBody: Buffer,
  webhookSecretHeader: string | undefined,
  signatureHeader: string | undefined,
): void {
  const secret = env.SMS_WEBHOOK_SECRET;
  if (!secret) {
    throw new AppError(500, 'WEBHOOK_SECRET_UNCONFIGURED', 'SMS webhook secret is missing');
  }

  if (webhookSecretHeader !== undefined) {
    const providedBuf = Buffer.from(webhookSecretHeader);
    const expectedBuf = Buffer.from(secret);
    if (
      providedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      return;
    }
    throw new AppError(401, 'INVALID_WEBHOOK_SECRET', 'Invalid SMS webhook secret');
  }

  if (signatureHeader) {
    const providedHex = signatureHeader.startsWith('sha256=')
      ? signatureHeader.slice(7)
      : signatureHeader;
    const expectedHex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    if (timingSafeHexEqual(providedHex, expectedHex)) {
      return;
    }
    throw new AppError(401, 'INVALID_WEBHOOK_SIGNATURE', 'SMS webhook HMAC signature mismatch');
  }

  throw new AppError(401, 'INVALID_WEBHOOK_SECRET', 'Missing SMS webhook secret or signature');
}

async function claimWebhookEventTx(
  tx: Prisma.TransactionClient,
  provider: string,
  payload: unknown,
  explicitKey?: string,
): Promise<boolean> {
  const rawStr = JSON.stringify(payload ?? {});
  const payloadHash = crypto.createHash('sha256').update(rawStr).digest('hex');
  const eventKey = explicitKey && explicitKey.length > 0 ? explicitKey : payloadHash;

  // Check first so MongoDB multi-document transactions are never aborted by an expected E11000
  const existing = await tx.webhookEvent.findUnique({
    where: { provider_eventKey: { provider, eventKey } },
    select: { id: true },
  });
  if (existing) {
    return false;
  }

  try {
    await tx.webhookEvent.create({
      data: {
        provider,
        eventKey,
        payloadHash,
        status: 'processed',
      },
    });
    return true;
  } catch (err) {
    if (isPrismaUniqueViolation(err)) {
      throw new RetryableTransactionError('Concurrent webhook claim conflict', err);
    }
    throw err;
  }
}

interface WhatsAppWebhookBody {
  entry?: Array<{
    changes?: Array<{
      value?: {
        statuses?: Array<{
          id?: string;
          status?: 'sent' | 'delivered' | 'read' | 'failed';
          errors?: Array<{ title?: string }>;
        }>;
        messages?: Array<{
          id?: string;
          from?: string;
          text?: { body?: string };
        }>;
      };
    }>;
  }>;
}

export async function processWhatsAppWebhook(payload: WhatsAppWebhookBody) {
  let updatedStatuses = 0;
  let optedOutCount = 0;
  let claimedAny = false;
  let totalItems = 0;

  await withSerializableRetry(() => prisma.$transaction(async (tx) => {
    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value;
        if (!value) continue;

        for (const st of value.statuses ?? []) {
          if (!st.id || !st.status) continue;
          totalItems += 1;
          const itemKey = `status:${st.id}:${st.status}`;
          const claimed = await claimWebhookEventTx(tx, 'whatsapp', st, itemKey);
          if (!claimed) continue;
          claimedAny = true;

          const mapped =
            st.status === 'delivered' || st.status === 'read'
              ? 'delivered'
              : st.status === 'failed'
                ? 'failed'
                : 'sent';

          // Guard against out-of-order status downgrades (never revert delivered back to sent)
          const statusFilter =
            mapped === 'sent'
              ? {
                  in: ['pending', 'sending', 'retry_scheduled'] as Array<
                    'pending' | 'sending' | 'retry_scheduled'
                  >,
                }
              : mapped === 'delivered'
                ? { not: 'delivered' as const }
                : { notIn: ['delivered'] as Array<'delivered'> };

          const res = await tx.notification.updateMany({
            where: { providerMsgId: st.id, status: statusFilter },
            data: {
              status: mapped,
              ...(mapped === 'failed' ? { error: st.errors?.[0]?.title ?? 'Delivery failed' } : {}),
            },
          });
          updatedStatuses += res.count;

          if (mapped === 'failed') {
            const notifs = await tx.notification.findMany({
              where: { providerMsgId: st.id, outboxId: { not: null } },
              select: { outboxId: true },
            });
            const outboxIds = notifs.map((n) => n.outboxId!).filter(Boolean);
            if (outboxIds.length > 0) {
              await tx.notificationOutbox.updateMany({
                where: { id: { in: outboxIds } },
                data: { lastError: st.errors?.[0]?.title ?? 'Delivery failed' },
              });
            }
          }
        }

        for (const msg of value.messages ?? []) {
          totalItems += 1;
          const itemKey = msg.id ? `msg:${msg.id}` : undefined;
          const claimed = await claimWebhookEventTx(tx, 'whatsapp', msg, itemKey);
          if (!claimed) continue;
          claimedAny = true;

          const text = msg.text?.body?.trim().toUpperCase();
          if (text === 'STOP' && msg.from) {
            const normalized = normalizeIndianPhone(msg.from);
            if (normalized) {
              const res = await tx.user.updateMany({
                where: { phone: normalized, role: 'patient' },
                data: { optedOut: true },
              });
              optedOutCount += res.count;
            }
          }
        }
      }
    }

    if (totalItems === 0) {
      claimedAny = await claimWebhookEventTx(tx, 'whatsapp', payload);
    }
  }));

  if (!claimedAny) {
    return { updatedStatuses: 0, optedOutCount: 0, deduplicated: true };
  }

  return {
    updatedStatuses,
    optedOutCount,
  };
}

interface SmsWebhookBody {
  requestId?: string;
  status?: 'sent' | 'delivered' | 'failed';
  mobile?: string;
  body?: string;
  error?: string;
}

const VALID_SMS_STATUSES = new Set(['sent', 'delivered', 'failed']);

export async function processSmsWebhook(payload: SmsWebhookBody) {
  if (payload.status !== undefined && !VALID_SMS_STATUSES.has(payload.status)) {
    throw new AppError(400, 'INVALID_WEBHOOK_STATUS', 'Unsupported SMS delivery status');
  }

  let updatedStatuses = 0;
  let optedOutCount = 0;

  const explicitKey =
    payload.requestId && payload.status ? `${payload.requestId}:${payload.status}` : undefined;

  const claimed = await withSerializableRetry(() => prisma.$transaction(async (tx) => {
    const ok = await claimWebhookEventTx(tx, 'sms', payload, explicitKey);
    if (!ok) return false;

    if (payload.requestId && payload.status) {
      const statusFilter =
        payload.status === 'sent'
          ? {
              in: ['pending', 'sending', 'retry_scheduled'] as Array<
                'pending' | 'sending' | 'retry_scheduled'
              >,
            }
          : payload.status === 'delivered'
            ? { not: 'delivered' as const }
            : { notIn: ['delivered'] as Array<'delivered'> };

      const res = await tx.notification.updateMany({
        where: { providerMsgId: payload.requestId, status: statusFilter },
        data: {
          status: payload.status,
          ...(payload.error ? { error: payload.error } : {}),
        },
      });
      updatedStatuses += res.count;
    }

    if (payload.body?.trim().toUpperCase() === 'STOP' && payload.mobile) {
      const normalized = normalizeIndianPhone(payload.mobile);
      if (normalized) {
        const res = await tx.user.updateMany({
          where: { phone: normalized, role: 'patient' },
          data: { optedOut: true },
        });
        optedOutCount += res.count;
      }
    }

    return true;
  }));

  if (!claimed) {
    return { updatedStatuses: 0, optedOutCount: 0, deduplicated: true };
  }

  return { updatedStatuses, optedOutCount };
}
