import { env } from '../../config/env.js';
import { MockMessagingProvider } from './mock.provider.js';
import type { MessagingProvider } from './provider.interface.js';
import { Msg91SmsProvider } from './sms.provider.js';
import { WhatsAppCloudProvider } from './whatsapp.provider.js';

export function createMessagingProvider(
  choice: 'mock' | 'sms' | 'whatsapp' = env.MESSAGING_PROVIDER,
): MessagingProvider {
  if (env.NODE_ENV === 'production' && choice === 'mock') {
    throw new Error('MESSAGING_PROVIDER=mock is strictly forbidden in production');
  }

  switch (choice) {
    case 'sms':
      return new Msg91SmsProvider();
    case 'whatsapp':
      return new WhatsAppCloudProvider();
    case 'mock':
    default:
      return new MockMessagingProvider();
  }
}

export function createSmsFallbackProvider(): MessagingProvider | null {
  if (env.MESSAGING_PROVIDER === 'mock') {
    if (env.NODE_ENV === 'production') {
      throw new Error('MESSAGING_PROVIDER=mock is strictly forbidden in production');
    }
    return new MockMessagingProvider();
  }
  if (!env.MSG91_AUTH_KEY) {
    return null;
  }
  return new Msg91SmsProvider();
}

export function createOtpProvider(): {
  primary: MessagingProvider;
  fallback: MessagingProvider | null;
} {
  if (env.MESSAGING_PROVIDER === 'mock') {
    if (env.NODE_ENV === 'production') {
      throw new Error('MESSAGING_PROVIDER=mock is strictly forbidden in production');
    }
    return { primary: new MockMessagingProvider(), fallback: null };
  }

  if (env.OTP_DELIVERY_CHANNEL === 'sms') {
    return { primary: new Msg91SmsProvider(), fallback: null };
  }

  if (
    env.OTP_DELIVERY_CHANNEL === 'whatsapp' ||
    (env.OTP_DELIVERY_CHANNEL === 'auto' && env.MESSAGING_PROVIDER === 'whatsapp')
  ) {
    return {
      primary: new WhatsAppCloudProvider(),
      fallback: env.MSG91_AUTH_KEY ? new Msg91SmsProvider() : null,
    };
  }

  return { primary: new Msg91SmsProvider(), fallback: null };
}
