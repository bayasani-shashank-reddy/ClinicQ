import { env } from '../../config/env.js';
import { smsCircuitBreaker } from '../../utils/circuitBreaker.js';
import type {
  MessagingProvider,
  MessagingTemplate,
  SendOptions,
  SendResult,
} from './provider.interface.js';

export class Msg91SmsProvider implements MessagingProvider {
  public readonly name = 'sms' as const;

  public async send(
    to: string,
    template: MessagingTemplate,
    params: Record<string, string | number>,
    options?: SendOptions,
  ): Promise<SendResult> {
    if (!env.MSG91_AUTH_KEY) {
      throw new Error('MSG91_AUTH_KEY is not configured');
    }

    return smsCircuitBreaker.execute(async () => {
      const res = await fetch('https://control.msg91.com/api/v5/flow/', {
        method: 'POST',
        headers: {
          authkey: env.MSG91_AUTH_KEY!,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          template_id: options?.templateOverride ?? env.MSG91_TEMPLATE_ID ?? template,
          sender: env.MSG91_SENDER_ID,
          short_url: '0',
          recipients: [{ mobiles: to.replace('+', ''), ...params }],
        }),
        signal: AbortSignal.timeout(10_000),
      });

      if (!res.ok) {
        const body = await res.text();
        throw new Error(`MSG91 SMS send failed (${res.status}): ${body}`);
      }

      const json = (await res.json()) as {
        type?: string;
        message?: string;
        request_id?: string;
      };
      if (json.type === 'error' || !json.request_id) {
        throw new Error(
          `MSG91 SMS rejected (${json.type ?? 'missing_id'}): ${json.message ?? 'Missing request_id'}`,
        );
      }

      return {
        providerMessageId: json.request_id,
        channel: 'sms',
      };
    });
  }
}
