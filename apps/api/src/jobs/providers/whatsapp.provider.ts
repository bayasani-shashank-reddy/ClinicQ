import { env } from '../../config/env.js';
import { whatsappCircuitBreaker } from '../../utils/circuitBreaker.js';
import type {
  MessagingProvider,
  MessagingTemplate,
  SendOptions,
  SendResult,
} from './provider.interface.js';

const TEMPLATE_NAME_MAP: Record<MessagingTemplate, string> = {
  otp: 'clinicq_otp',
  confirmation: 'clinicq_booking_confirmation',
  reminder_24h: 'clinicq_reminder_24h',
  reminder_2h: 'clinicq_reminder_2h',
  turn_near: 'clinicq_turn_near',
  delay_notice: 'clinicq_delay_notice',
  waitlist_offer: 'clinicq_waitlist_offer',
  cancellation: 'clinicq_booking_cancelled',
  reschedule: 'clinicq_booking_rescheduled',
};

const PARAM_ORDER: Record<MessagingTemplate, string[]> = {
  otp: ['otp', 'ttlMinutes'],
  confirmation: ['patientName', 'clinicName', 'doctorName', 'tokenNo', 'date', 'time'],
  reminder_24h: ['patientName', 'clinicName', 'doctorName', 'tokenNo', 'date', 'time'],
  reminder_2h: ['patientName', 'clinicName', 'doctorName', 'tokenNo', 'date', 'time'],
  turn_near: ['patientName', 'clinicName', 'doctorName', 'tokenNo', 'date', 'time'],
  delay_notice: ['patientName', 'clinicName', 'doctorName', 'tokenNo', 'date', 'time'],
  waitlist_offer: ['patientName', 'clinicName', 'doctorName', 'tokenNo', 'date', 'time'],
  cancellation: ['patientName', 'clinicName', 'doctorName', 'tokenNo', 'date', 'time'],
  reschedule: ['patientName', 'clinicName', 'doctorName', 'tokenNo', 'date', 'time'],
};

const LOCALE_LANGUAGE_CODE: Record<string, string> = {
  en: 'en',
  te: 'te',
  hi: 'hi',
};

export class WhatsAppCloudProvider implements MessagingProvider {
  public readonly name = 'whatsapp' as const;

  public async send(
    to: string,
    template: MessagingTemplate,
    params: Record<string, string | number>,
    options?: SendOptions,
  ): Promise<SendResult> {
    if (!env.WHATSAPP_ACCESS_TOKEN || !env.WHATSAPP_PHONE_NUMBER_ID) {
      throw new Error('WhatsApp Cloud API credentials are not configured');
    }

    return whatsappCircuitBreaker.execute(async () => {
      const endpoint = `https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`;
      const orderedKeys = PARAM_ORDER[template] ?? Object.keys(params);
      const bodyParameters = orderedKeys
        .filter((k) => params[k] !== undefined)
        .map((k) => ({
          type: 'text',
          text: String(params[k]),
        }));

      const languageCode = LOCALE_LANGUAGE_CODE[options?.locale ?? 'en'] ?? 'en';
      const components: Array<Record<string, unknown>> = [
        {
          type: 'body',
          parameters: bodyParameters,
        },
      ];

      // Meta Authentication templates for OTP support copy-code button parameter when template is 'otp'
      if (template === 'otp' && params.otp !== undefined) {
        components.push({
          type: 'button',
          sub_type: 'url',
          index: '0',
          parameters: [{ type: 'text', text: String(params.otp) }],
        });
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: to.replace('+', ''),
          type: 'template',
          template: {
            name: options?.templateOverride ?? TEMPLATE_NAME_MAP[template],
            language: { code: languageCode },
            components,
          },
        }),
        signal: AbortSignal.timeout(10_000),
      });

      if (!res.ok) {
        const text = await res.text();
        throw new Error(`WhatsApp Cloud API failed (${res.status}): ${text}`);
      }

      const json = (await res.json()) as { messages?: Array<{ id?: string }> };
      const messageId = json.messages?.[0]?.id;
      if (!messageId) {
        throw new Error('WhatsApp Cloud API response missing message ID');
      }

      return {
        providerMessageId: messageId,
        channel: 'whatsapp',
      };
    });
  }
}
