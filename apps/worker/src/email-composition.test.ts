import { ConfigError, SecretValue } from '@fixora/platform-config';
import type { EmailProviderConfig } from '@fixora/platform-notifications/resend';
import { describe, expect, test } from 'vitest';

import { composeEmailChannel } from './email-composition.js';

/**
 * FIX-ENG-006 acceptance criterion "with the provider set to none, no email leaves any environment"
 * and plan D-4: `none` composes no channel whatever else is set; `resend` without the switch-on
 * record (on main) refuses the start; nothing here can reach the network (a counting `fetch`).
 */
const config = (provider: 'none' | 'resend', marketingFrom?: string): EmailProviderConfig => ({
  EMAIL_PROVIDER_MARKETING_FROM_ADDRESS: marketingFrom,
  EMAIL_PROVIDER: provider,
  EMAIL_PROVIDER_SECRET: new SecretValue('re_test_key'),
  EMAIL_PROVIDER_WEBHOOK_SECRET: undefined,
  EMAIL_PROVIDER_FROM_ADDRESS: 'notices@send.fixora.example',
  EMAIL_PROVIDER_WEBHOOK_TOLERANCE_SECONDS: undefined,
  EMAIL_PROVIDER_DAILY_SEND_LIMIT: 100,
  EMAIL_PROVIDER_MONTHLY_SEND_LIMIT: 3000,
});
const ON = { switchedOnAt: '2026-11-01T00:00:00.000Z', decisionRecord: 'test only' };

describe('FIX-ENG-006: the worker email channel composition', () => {
  test('none composes no channel in every environment, even with a switch-on record and every key', () => {
    let calls = 0;
    const fake = (() => {
      calls += 1;
      return Promise.resolve(new Response('{}'));
    }) as unknown as typeof fetch;
    for (const env of ['development', 'staging', 'production']) {
      expect(composeEmailChannel(config('none'), env, { fetch: fake })).toBeUndefined();
      expect(
        composeEmailChannel(config('none'), env, { switchOn: ON, fetch: fake }),
      ).toBeUndefined();
    }
    expect(calls).toBe(0);
  });

  test('resend without the switch-on record (main) refuses the start', () => {
    expect(() => composeEmailChannel(config('resend'), 'staging')).toThrow(ConfigError);
  });

  test('resend with a switch-on record composes the sender and the limits, and makes no call on composition', () => {
    let calls = 0;
    const fake = (() => {
      calls += 1;
      return Promise.resolve(new Response('{}'));
    }) as unknown as typeof fetch;
    const channel = composeEmailChannel(config('resend'), 'staging', { switchOn: ON, fetch: fake });
    expect(channel?.limits).toEqual({ daily: 100, monthly: 3000 });
    expect(channel?.sender.name).toBe('resend');
    expect(calls).toBe(0);
  });

  test('FIX-ENG-007 D-12: the marketing stream exists only with a marketing sender of its own', () => {
    const compose = (marketingFrom?: string) =>
      composeEmailChannel(config('resend', marketingFrom), 'staging', { switchOn: ON });
    expect(compose()?.marketingStream).toBe(false);
    expect(compose('offers@news.fixora.example')?.marketingStream).toBe(true);
  });
});
