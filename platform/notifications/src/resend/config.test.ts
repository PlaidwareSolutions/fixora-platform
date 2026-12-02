import { ConfigError, SecretValue } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import {
  type EmailProviderConfig,
  emailProviderSection,
  emailSenderSelectionFrom,
  emailWebhookSelectionFrom,
} from './config.js';

const EMPTY: EmailProviderConfig = {
  EMAIL_PROVIDER: 'none',
  EMAIL_PROVIDER_SECRET: undefined,
  EMAIL_PROVIDER_WEBHOOK_SECRET: undefined,
  EMAIL_PROVIDER_FROM_ADDRESS: undefined,
  EMAIL_PROVIDER_WEBHOOK_TOLERANCE_SECONDS: undefined,
  EMAIL_PROVIDER_DAILY_SEND_LIMIT: undefined,
  EMAIL_PROVIDER_MONTHLY_SEND_LIMIT: undefined,
  EMAIL_PROVIDER_MARKETING_FROM_ADDRESS: undefined,
};
const base: EmailProviderConfig = EMPTY;
const resend = (extra: Partial<EmailProviderConfig> = {}): EmailProviderConfig => ({
  ...EMPTY,
  EMAIL_PROVIDER: 'resend',
  EMAIL_PROVIDER_SECRET: new SecretValue('re_key'),
  EMAIL_PROVIDER_WEBHOOK_SECRET: new SecretValue('whsec_a2V5'),
  EMAIL_PROVIDER_FROM_ADDRESS: 'notices@send.fixora.example',
  EMAIL_PROVIDER_WEBHOOK_TOLERANCE_SECONDS: 300,
  ...extra,
});

function findings(work: () => unknown): string[] {
  try {
    work();
  } catch (error) {
    if (error instanceof ConfigError) {
      expect(JSON.stringify(error.findings)).not.toMatch(/re_key|whsec_a2V5/);
      return error.findings.map((f) => `${f.code} ${f.key}`);
    }
    throw error;
  }
  return [];
}

describe('FIX-ENG-006: the emailProvider section (plan D-4, D-9, D-14)', () => {
  test('none composes nothing on either side, whatever else is set', () => {
    expect(emailSenderSelectionFrom(base, true)).toEqual({ provider: 'none' });
    expect(emailWebhookSelectionFrom(base, true)).toEqual({ provider: 'none' });
  });

  test('resend without the switch-on record refuses the start on both sides', () => {
    expect(findings(() => emailSenderSelectionFrom(resend(), false))).toContain(
      'CONFIG_INVALID EMAIL_PROVIDER',
    );
    expect(findings(() => emailWebhookSelectionFrom(resend(), false))).toContain(
      'CONFIG_INVALID EMAIL_PROVIDER',
    );
  });

  test('missing keys are named by key, never by value', () => {
    expect(
      findings(() => emailSenderSelectionFrom({ ...EMPTY, EMAIL_PROVIDER: 'resend' }, true)).sort(),
    ).toEqual([
      'CONFIG_MISSING EMAIL_PROVIDER_FROM_ADDRESS',
      'CONFIG_MISSING EMAIL_PROVIDER_SECRET',
    ]);
    expect(
      findings(() =>
        emailWebhookSelectionFrom({ ...EMPTY, EMAIL_PROVIDER: 'resend' }, true),
      ).sort(),
    ).toEqual([
      'CONFIG_MISSING EMAIL_PROVIDER_WEBHOOK_SECRET',
      'CONFIG_MISSING EMAIL_PROVIDER_WEBHOOK_TOLERANCE_SECONDS',
    ]);
  });

  test('the sender is never on plaidware.com (ADR-0020 decision 3)', () => {
    for (const from of [
      'solutions@plaidware.com',
      'x@mail.plaidware.com',
      'Name <a@b.example>',
      'a@B.example',
    ]) {
      expect(
        findings(() =>
          emailSenderSelectionFrom(resend({ EMAIL_PROVIDER_FROM_ADDRESS: from }), true),
        ),
      ).toEqual(['CONFIG_INVALID EMAIL_PROVIDER_FROM_ADDRESS']);
    }
    expect(
      emailSenderSelectionFrom(resend({ EMAIL_PROVIDER_FROM_ADDRESS: 'a@notplaidware.com' }), true)
        .provider,
    ).toBe('resend');
  });

  test('limits: both or none; the daily never above the monthly', () => {
    const none = emailSenderSelectionFrom(resend({ EMAIL_PROVIDER_DAILY_SEND_LIMIT: 100 }), true);
    expect(none.provider === 'resend' && none.limits).toBeNull();
    const both = emailSenderSelectionFrom(
      resend({ EMAIL_PROVIDER_DAILY_SEND_LIMIT: 100, EMAIL_PROVIDER_MONTHLY_SEND_LIMIT: 3000 }),
      true,
    );
    expect(both.provider === 'resend' && both.limits).toEqual({ daily: 100, monthly: 3000 });
    expect(
      findings(() =>
        emailSenderSelectionFrom(
          resend({ EMAIL_PROVIDER_DAILY_SEND_LIMIT: 101, EMAIL_PROVIDER_MONTHLY_SEND_LIMIT: 100 }),
          true,
        ),
      ),
    ).toEqual(['CONFIG_INVALID EMAIL_PROVIDER_DAILY_SEND_LIMIT']);
  });

  test('review M-2: a limit above the free tier is refused when the section is read', () => {
    const daily = emailProviderSection.fields.EMAIL_PROVIDER_DAILY_SEND_LIMIT.spec;
    const monthly = emailProviderSection.fields.EMAIL_PROVIDER_MONTHLY_SEND_LIMIT.spec;
    expect(daily.parse('100').ok).toBe(true);
    expect(daily.parse('101').ok).toBe(false);
    expect(monthly.parse('3000').ok).toBe(true);
    expect(monthly.parse('3001').ok).toBe(false);
  });

  test('FIX-ENG-007 D-12: the marketing sender is optional, apart from the service one and never on plaidware.com', () => {
    const none = emailSenderSelectionFrom(resend(), true);
    expect(none.provider === 'resend' && none.marketingFrom).toBeNull();
    const set = emailSenderSelectionFrom(
      resend({ EMAIL_PROVIDER_MARKETING_FROM_ADDRESS: 'news@offers.fixora.example' }),
      true,
    );
    expect(set.provider === 'resend' && set.marketingFrom).toBe('news@offers.fixora.example');
    for (const bad of [
      'News <news@offers.fixora.example>',
      'news@plaidware.com',
      'news@mail.plaidware.com',
      'notices@send.fixora.example', // the service sender
    ]) {
      expect(
        findings(() =>
          emailSenderSelectionFrom(resend({ EMAIL_PROVIDER_MARKETING_FROM_ADDRESS: bad }), true),
        ),
        bad,
      ).toEqual(['CONFIG_INVALID EMAIL_PROVIDER_MARKETING_FROM_ADDRESS']);
    }
    // none composes nothing, whatever the marketing address says
    expect(
      emailSenderSelectionFrom(
        { ...base, EMAIL_PROVIDER_MARKETING_FROM_ADDRESS: 'news@plaidware.com' },
        false,
      ),
    ).toEqual({ provider: 'none' });
  });
});
