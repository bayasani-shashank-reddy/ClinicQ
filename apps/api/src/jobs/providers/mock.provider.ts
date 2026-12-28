import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import type {
  MessagingProvider,
  MessagingTemplate,
  SendOptions,
  SendResult,
} from './provider.interface.js';

export interface MockSentMessage {
  to: string;
  template: MessagingTemplate;
  params: Record<string, string | number>;
  providerMessageId: string;
  channel: 'whatsapp' | 'sms';
  sentAt: string;
}

const recentMockMessages: MockSentMessage[] = [];

export function getRecentMockMessages(): readonly MockSentMessage[] {
  return recentMockMessages;
}

export function clearMockMessages(): void {
  recentMockMessages.length = 0;
}

export class MockMessagingProvider implements MessagingProvider {
  public readonly name = 'mock' as const;

  public send(
    to: string,
    template: MessagingTemplate,
    params: Record<string, string | number>,
    _options?: SendOptions,
  ): Promise<SendResult> {
    const providerMessageId = `mock_${crypto.randomUUID()}`;
    const channel: 'whatsapp' | 'sms' =
      template === 'otp' && env.OTP_DELIVERY_CHANNEL !== 'whatsapp' ? 'sms' : 'whatsapp';

    const shouldExposeOtpInTestLog =
      env.NODE_ENV === 'test' || process.env.CLINICQ_E2E_MOCK_OTP === '1';
    const safeParams =
      template === 'otp' && !shouldExposeOtpInTestLog ? { ...params, otp: '[REDACTED]' } : params;

    const entry: MockSentMessage = {
      to,
      template,
      params: safeParams,
      providerMessageId,
      channel,
      sentAt: new Date().toISOString(),
    };
    recentMockMessages.push(entry);
    if (recentMockMessages.length > 200) {
      recentMockMessages.shift();
    }

    console.info(
      `[ClinicQ Mock ${channel.toUpperCase()}] to=${to} template=${template} params=${JSON.stringify(safeParams)} id=${providerMessageId}`,
    );

    return Promise.resolve({ providerMessageId, channel });
  }
}
