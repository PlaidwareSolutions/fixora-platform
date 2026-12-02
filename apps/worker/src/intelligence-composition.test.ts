import { DEFAULT_INTELLIGENCE_JOB_SETTINGS } from '@fixora/domain-intelligence/application';
import { describe, expect, test } from 'vitest';

import {
  AI_TRAINING_EVALUATION_CONSENT,
  INTELLIGENCE_JOB_SETTINGS,
  createEvaluationConsentReader,
  outboxEventSource,
} from './intelligence-composition.js';

/**
 * FIX-INT-004 plan D-8 and D-15: the worker's reading of Customer & Identity's consent answer.
 * Only an account `GRANTED` of the AI training and evaluation consent is `GRANTED`; an answer that
 * cannot be read is a throw (Intelligence treats it as unverified and writes nothing), and no
 * message carries the person or the answer.
 */
const USER = '5b0e1c52-6f0d-4c1e-9a6f-3f1f6f2f9a10';
const answer = (consents: readonly { consentType: string; status: string }[]) =>
  createEvaluationConsentReader({
    getEffectiveConsent: (userId) => {
      expect(userId).toBe(USER);
      return Promise.resolve({ consents });
    },
  })(USER);
const evaluation = (status: string) => ({ consentType: AI_TRAINING_EVALUATION_CONSENT, status });

describe('FIX-INT-004: the Intelligence composition of the worker', () => {
  test('GRANTED only for a granted AI training and evaluation consent', async () => {
    expect(await answer([evaluation('GRANTED')])).toBe('GRANTED');
    expect(
      await answer([{ consentType: 'marketing', status: 'WITHDRAWN' }, evaluation('GRANTED')]),
    ).toBe('GRANTED');
    expect(await answer([evaluation('WITHDRAWN')])).toBe('NOT_GRANTED');
    expect(await answer([evaluation('NOT_GRANTED')])).toBe('NOT_GRANTED');
    // another consent being granted says nothing about this use
    expect(
      await answer([{ consentType: 'marketing', status: 'GRANTED' }, evaluation('NOT_GRANTED')]),
    ).toBe('NOT_GRANTED');
  });

  test('an answer that cannot be read throws, without the person or the answer in the message', async () => {
    for (const consents of [
      [],
      [{ consentType: 'marketing', status: 'GRANTED' }],
      [evaluation('GRANTED'), evaluation('WITHDRAWN')],
      [evaluation('granted')],
      [evaluation('PENDING_SECRET_STATUS')],
    ]) {
      const error = await answer(consents).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).not.toContain(USER);
      expect(String(error)).not.toContain('PENDING_SECRET_STATUS');
    }
    // the read itself failing is the caller's to see
    await expect(
      createEvaluationConsentReader({
        getEffectiveConsent: () => Promise.reject(new Error('identity down')),
      })(USER),
    ).rejects.toThrow('identity down');
  });

  test('the job settings are the domain defaults, validated and frozen; the event source is frozen', () => {
    expect(INTELLIGENCE_JOB_SETTINGS).toEqual(DEFAULT_INTELLIGENCE_JOB_SETTINGS);
    expect(Object.isFrozen(INTELLIGENCE_JOB_SETTINGS)).toBe(true);
    expect(Object.isFrozen(outboxEventSource)).toBe(true);
  });
});
