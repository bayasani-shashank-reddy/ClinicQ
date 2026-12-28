import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import * as webhookService from './service.js';

function timingSafeStringEqual(aStr: string, bStr: string): boolean {
  const a = Buffer.from(aStr, 'utf8');
  const b = Buffer.from(bStr, 'utf8');
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function verifyWhatsAppChallengeHandler(req: Request, res: Response): void {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (
    mode === 'subscribe' &&
    typeof token === 'string' &&
    env.WHATSAPP_VERIFY_TOKEN &&
    timingSafeStringEqual(token, env.WHATSAPP_VERIFY_TOKEN)
  ) {
    res.status(200).send(typeof challenge === 'string' ? challenge : '');
    return;
  }
  throw new AppError(403, 'WEBHOOK_VERIFY_FAILED', 'Invalid webhook verify token');
}

export async function whatsappWebhookHandler(req: Request, res: Response): Promise<void> {
  const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
  webhookService.verifyWhatsAppSignature(rawBody, req.header('x-hub-signature-256'));
  const body =
    req.body && Object.keys(req.body as Record<string, unknown>).length > 0
      ? (req.body as Parameters<typeof webhookService.processWhatsAppWebhook>[0])
      : (JSON.parse(rawBody.toString('utf8')) as Parameters<
          typeof webhookService.processWhatsAppWebhook
        >[0]);
  const result = await webhookService.processWhatsAppWebhook(body);
  res.status(200).json(result);
}

export async function smsWebhookHandler(req: Request, res: Response): Promise<void> {
  const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
  webhookService.verifySmsWebhookAuth(
    rawBody,
    req.header('x-webhook-secret'),
    req.header('x-clinicq-signature'),
  );
  const result = await webhookService.processSmsWebhook(
    req.body as Parameters<typeof webhookService.processSmsWebhook>[0],
  );
  res.status(200).json(result);
}
