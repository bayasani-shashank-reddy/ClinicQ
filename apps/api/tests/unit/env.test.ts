import { describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env.js';

describe('env startup validation', () => {
  const validEnv = {
    NODE_ENV: 'test',
    PORT: '4000',
    DATABASE_URL: 'postgresql://clinicq:clinicq_dev_password@localhost:5432/clinicq',
    REDIS_URL: 'redis://localhost:6379',
    JWT_ACCESS_SECRET: 'a_very_long_access_secret_at_least_32_characters',
    JWT_REFRESH_SECRET: 'a_very_long_refresh_secret_at_least_32_characters',
  };

  it('parses valid configuration with defaults', () => {
    const parsed = parseEnv(validEnv);
    expect(parsed.PORT).toBe(4000);
    expect(parsed.MESSAGING_PROVIDER).toBe('mock');
    expect(parsed.CUTOFF_MINUTES).toBe(60);
    expect(parsed.COOKIE_CROSS_SITE).toBe(false);
    expect(parsed.SMS_WEBHOOK_SECRET).toBeUndefined();

    const withSmsSecret = parseEnv({
      ...validEnv,
      SMS_WEBHOOK_SECRET: 'sms_webhook_test_secret',
    });
    expect(withSmsSecret.SMS_WEBHOOK_SECRET).toBe('sms_webhook_test_secret');
  });

  it('fails loudly when required secrets are missing or too short', () => {
    expect(() =>
      parseEnv({
        ...validEnv,
        DATABASE_URL: undefined,
      }),
    ).toThrow(/DATABASE_URL/);

    expect(() =>
      parseEnv({
        ...validEnv,
        JWT_ACCESS_SECRET: 'short',
      }),
    ).toThrow(/JWT_ACCESS_SECRET/);
  });
});
