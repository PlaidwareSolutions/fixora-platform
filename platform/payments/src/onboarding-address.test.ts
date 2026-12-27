import { NEVER_CANCELLED, PROVIDER_UNAVAILABLE } from '@fixora/platform-adapters';
import { describe, expect, test } from 'vitest';

import { askOnboardingAddress } from './index.js';
import { isMutatingOperation } from './ports.js';
import { createScriptedPaymentProvider, fail, scriptedFailure, succeed } from './testing.js';

/** G-COM-002-11 (a), plan B-33 to B-35: another setup address for an account that exists. */
const CONTEXT = { correlationId: 'onboarding-address', cancellation: NEVER_CANCELLED };
const INPUT = { payeeReference: 'acct_1' };
const ADDRESS = {
  url: 'https://provider.example/setup/1',
  expiresAt: new Date('2026-12-25T11:00:00.000Z'),
};

describe('askOnboardingAddress', () => {
  test('answers the address for the account that was named, and asks each time', async () => {
    const fake = createScriptedPaymentProvider();
    const next = { ...ADDRESS, url: 'https://provider.example/setup/2' };
    fake.scripts.createOnboardingAddress.script(succeed(ADDRESS), succeed(next));
    expect(await askOnboardingAddress(fake.providers, INPUT, CONTEXT)).toEqual(ADDRESS);
    expect(await askOnboardingAddress(fake.providers, INPUT, CONTEXT)).toEqual(next);
    expect(fake.sentInputs('createOnboardingAddress')).toEqual([INPUT, INPUT]);
  });

  test('it is not a recorded call: no operation id (ADR-0019 PC-1, note of 2026-12-25)', () => {
    expect(isMutatingOperation('createOnboardingAddress')).toBe(false);
  });

  test.each([
    ['no address', { ...ADDRESS, url: null }],
    ['another protocol', { ...ADDRESS, url: 'http://provider.example/setup/1' }],
    ['no time', { url: ADDRESS.url }],
    ['nothing', null],
  ])('%s is an answer nobody can use', async (_, answer) => {
    const fake = createScriptedPaymentProvider();
    fake.scripts.createOnboardingAddress.script(succeed(answer));
    await expect(askOnboardingAddress(fake.providers, INPUT, CONTEXT)).rejects.toMatchObject({
      code: 'PROVIDER_INVALID_RESPONSE',
    });
  });

  test('a provider failure stays as it is; anything else is an unknown outcome; nothing is asked twice', async () => {
    for (const [scripted, code] of [
      [scriptedFailure(PROVIDER_UNAVAILABLE, 'createOnboardingAddress'), 'PROVIDER_UNAVAILABLE'],
      [fail(new Error('lost')), 'PROVIDER_OUTCOME_UNKNOWN'],
    ] as const) {
      const fake = createScriptedPaymentProvider();
      fake.scripts.createOnboardingAddress.script(scripted);
      await expect(askOnboardingAddress(fake.providers, INPUT, CONTEXT)).rejects.toMatchObject({
        code,
      });
      expect(fake.scripts.createOnboardingAddress.callCount).toBe(1);
    }
  });

  test('only registered providers and a recorded reference', async () => {
    const fake = createScriptedPaymentProvider();
    const shaped = { provider: 'scripted', gateway: fake.gateway, payouts: fake.payouts } as never;
    await expect(askOnboardingAddress(shaped, INPUT, CONTEXT)).rejects.toThrow(TypeError);
    await expect(
      askOnboardingAddress(fake.providers, { payeeReference: '' }, CONTEXT),
    ).rejects.toThrow(TypeError);
    expect(fake.scripts.createOnboardingAddress.callCount).toBe(0);
  });
});
