export type MessagingTemplate =
  | 'otp'
  | 'confirmation'
  | 'reminder_24h'
  | 'reminder_2h'
  | 'turn_near'
  | 'delay_notice'
  | 'waitlist_offer'
  | 'cancellation'
  | 'reschedule';

export interface SendOptions {
  locale?: string;
  templateOverride?: string;
  customBody?: string;
}

export interface SendResult {
  providerMessageId: string;
  channel: 'whatsapp' | 'sms';
}

export interface MessagingProvider {
  readonly name: 'mock' | 'sms' | 'whatsapp';
  send(
    to: string,
    template: MessagingTemplate,
    params: Record<string, string | number>,
    options?: SendOptions,
  ): Promise<SendResult>;
}
