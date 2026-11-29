import { describe, expect, test } from 'vitest';

import { MAX_RETRY_ATTEMPTS, backoffMs, retryPolicyOf, validateDeliverySettings } from './jobs.js';

/**
 * FIX-ENG-004 D-10 (FIX-ENG-003 review m6; FIX-ENG-002 D-16): the retry configuration is engineering
 * configuration validated before any job is built, an upper cap included; no product count is chosen
 * here. The backoff doubles from its base and never passes its cap.
 */
const jobs = { intervalMs: 60_000, runBoundMs: 45_000, pageSize: 100 };
const retry = {
  maxAttempts: 3,
  settingsVersion: 1,
  backoffBaseMs: 60_000,
  backoffMaxMs: 900_000,
  staleSentAfterMs: 900_000,
};

describe('FIX-ENG-004 D-10: the delivery settings', () => {
  test('a valid configuration passes, frozen, as given', () => {
    const settings = validateDeliverySettings(jobs, retry);
    expect(settings.retry).toEqual({
      retryPolicy: {
        policyName: 'engineering.in-app-delivery-retry',
        policyVersion: 1,
        maxAttempts: 3,
      },
      backoffBaseMs: 60_000,
      backoffMaxMs: 900_000,
      staleSentAfterMs: 900_000,
    });
    expect(settings.jobs).toEqual(jobs);
    expect(Object.isFrozen(settings.retry)).toBe(true);
  });

  test.each([
    ['no retry budget', { ...retry, maxAttempts: undefined }, /maxAttempts/],
    ['a zero budget', { ...retry, maxAttempts: 0 }, /maxAttempts/],
    [
      'a budget above the engineering cap',
      { ...retry, maxAttempts: MAX_RETRY_ATTEMPTS + 1 },
      /maxAttempts/,
    ],
    ['no settings version', { ...retry, settingsVersion: 0 }, /settingsVersion/],
    ['a cap below the base', { ...retry, backoffMaxMs: 30_000 }, /backoffMaxMs/],
    ['a fractional base', { ...retry, backoffBaseMs: 1.5 }, /backoffBaseMs/],
    ['no stale age', { ...retry, staleSentAfterMs: undefined }, /staleSentAfterMs/],
  ])('%s is refused, naming the setting and never its value', (_name, value, message) => {
    expect(() => validateDeliverySettings(jobs, value)).toThrow(message);
    expect(() => validateDeliverySettings(jobs, value)).not.toThrow(/\d{4,}/);
  });

  test('a job setting out of range is refused', () => {
    expect(() => validateDeliverySettings({ ...jobs, pageSize: 0 }, retry)).toThrow(/pageSize/);
    expect(() => validateDeliverySettings({ ...jobs, intervalMs: 10 }, retry)).toThrow(
      /intervalMs/,
    );
  });

  test('the backoff doubles after each failed attempt and stops at its cap', () => {
    const settings = validateDeliverySettings(jobs, retry).retry;
    expect([1, 2, 3, 4, 5, 6].map((n) => backoffMs(settings, n))).toEqual([
      60_000, 120_000, 240_000, 480_000, 900_000, 900_000,
    ]);
  });
});

describe('FIX-ENG-006 D-7: no email retry setting exists', () => {
  test('an EMAIL notice is decided with no policy; IN_APP keeps the in-app settings', () => {
    const settings = validateDeliverySettings(jobs, retry);
    const of = (channel: 'EMAIL' | 'IN_APP') =>
      retryPolicyOf({ channel } as Parameters<typeof retryPolicyOf>[0], settings.retry);
    expect(of('EMAIL')).toBeNull();
    expect(of('IN_APP')).toBe(settings.retry.retryPolicy);
  });
});
