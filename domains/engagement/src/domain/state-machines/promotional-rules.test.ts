import { describe, expect, test } from 'vitest';

import {
  deliveryEligibility,
  eligibilityOf,
  promotionalEligibility,
  readPolicyDecision,
} from './delivery-rules.js';
import {
  consent,
  eligibleFacts,
  notification,
  preference,
  promotionalNotification,
  suppression,
} from './fixtures.test-support.js';
import { settlementOf } from './promotional-settlement.js';

/**
 * FIX-ENG-007 plan D-4, D-6, D-9, D-13 as pure rules (review 2026-12-02, major 2): the promotional
 * recheck refuses in a fixed order and passes only with every fact in place; a MARKETING suppression
 * never touches a transactional notice; a send settles from its notices exactly as D-6 says.
 */

const PERMIT = Object.freeze({
  policyName: 'growth.promotional-contact',
  policyVersion: 1,
  decision: 'PERMIT',
  reasonCodes: [],
  evaluatedAt: new Date('2026-12-08T09:00:00Z'),
});
const DENY = Object.freeze({ ...PERMIT, decision: 'DENY', reasonCodes: ['FREQUENCY_CAP'] });
const marketing = (channel: 'IN_APP' | 'EMAIL' = 'IN_APP') =>
  Object.freeze({ ...suppression(channel), scope: 'MARKETING' as const });

const facts = (overrides: Record<string, unknown> = {}) =>
  Object.freeze({ ...eligibleFacts(), mode: 'TEST', policy: PERMIT, ...overrides });
const promo = (f: unknown, n = promotionalNotification('QUEUED')) =>
  promotionalEligibility(n, f, 'test');
const refused = (reason: string) => ({ eligible: false, reason });

describe('D-4: the promotional recheck', () => {
  test('eligible only in TEST or LIVE with no suppression, a recorded marketing consent, an enabled preference and a PERMIT, in-app', () => {
    expect(promo(facts())).toEqual({ eligible: true });
    expect(promo(facts({ mode: 'LIVE' }))).toEqual({ eligible: true });
  });

  test('step 1: OFF refuses before any fact is read (no fact is needed, none is checked)', () => {
    expect(promo({ mode: 'OFF' })).toEqual(refused('PROMOTIONAL_DELIVERY_OFF'));
    expect(promo(facts({ mode: 'OFF', suppressions: [suppression()] }))).toEqual(
      refused('PROMOTIONAL_DELIVERY_OFF'),
    );
    expect(() => promo(facts({ mode: 'ON' }))).toThrow(TypeError);
    expect(() => promo(facts({ policy: undefined }))).toThrow(TypeError);
  });

  test('step 2: any suppression on the channel refuses, ALL or MARKETING; one on another channel does not', () => {
    expect(promo(facts({ suppressions: [suppression()] }))).toEqual(refused('SUPPRESSED'));
    expect(promo(facts({ suppressions: [marketing()] }))).toEqual(refused('SUPPRESSED'));
    expect(promo(facts({ suppressions: [marketing('EMAIL'), suppression('EMAIL')] }))).toEqual({
      eligible: true,
    });
  });

  test('step 3: only a GRANTED consent on the RECORDED_CONSENT basis passes; the in-app basis is not a marketing consent', () => {
    for (const fact of [
      consent({ granted: true, basis: 'NOT_REQUIRED' }),
      consent({ granted: false, basis: null }),
      consent({ granted: null, basis: null }),
      null,
    ]) {
      expect(promo(facts({ consent: fact }))).toEqual(refused('CONSENT_NOT_GRANTED'));
    }
  });

  test('step 4: a preference that is not ENABLED refuses (NOT_SET is off, OD-W7-12)', () => {
    expect(promo(facts({ preference: preference({ enabled: false }) }))).toEqual(
      refused('PREFERENCE_NOT_ENABLED'),
    );
    expect(promo(facts({ preference: preference({ enabled: null }) }))).toEqual(
      refused('PREFERENCE_NOT_ENABLED'),
    );
    expect(promo(facts({ preference: null }))).toEqual(refused('PREFERENCE_NOT_ENABLED'));
  });

  test('step 5: no policy is undecided; a malformed answer is unknown; DENY is denied; each refuses', () => {
    expect(promo(facts({ policy: null }))).toEqual(refused('PROMOTIONAL_POLICY_UNDECIDED'));
    expect(promo(facts({ policy: DENY }))).toEqual(refused('PROMOTIONAL_POLICY_DENIED'));
    for (const malformed of [
      'PERMIT',
      42,
      {},
      { ...PERMIT, policyName: 'Growth Policy' },
      { ...PERMIT, policyVersion: 0 },
      { ...PERMIT, decision: 'permit' },
      { ...PERMIT, decision: 'REVIEW' },
      { ...PERMIT, reasonCodes: ['not a code'] },
      { ...PERMIT, evaluatedAt: '2026-12-08T09:00:00Z' },
      { ...PERMIT, evaluatedAt: new Date('nonsense') },
    ]) {
      expect(readPolicyDecision(malformed)).toBeUndefined();
      expect(promo(facts({ policy: malformed }))).toEqual(refused('PROMOTIONAL_POLICY_UNKNOWN'));
    }
    expect(readPolicyDecision(PERMIT)).toMatchObject({ decision: 'PERMIT' });
  });

  test('step 6: EMAIL is refused while no quiet-hours configuration exists (OD-W7-10)', () => {
    const email = promotionalNotification('QUEUED', { channel: 'EMAIL' });
    const emailFacts = facts({
      consent: consent({ channel: 'EMAIL' }),
      preference: preference({ channel: 'EMAIL' }),
    });
    expect(promo(emailFacts, email)).toEqual(refused('QUIET_HOURS_UNCONFIGURED'));
  });

  test('the order: the earliest failing step names the reason (a suppressed person is never told about consent)', () => {
    const everything = facts({
      suppressions: [marketing()],
      consent: null,
      preference: null,
      policy: null,
    });
    expect(promo(everything)).toEqual(refused('SUPPRESSED'));
    expect(promo({ ...everything, suppressions: [] })).toEqual(refused('CONSENT_NOT_GRANTED'));
    expect(promo({ ...everything, suppressions: [], consent: consent() })).toEqual(
      refused('PREFERENCE_NOT_ENABLED'),
    );
    expect(
      promo({ ...everything, suppressions: [], consent: consent(), preference: preference() }),
    ).toEqual(refused('PROMOTIONAL_POLICY_UNDECIDED'));
  });

  test('a transactional notice never takes the promotional rule, and the rules are routed by class', () => {
    expect(() => promo(facts(), notification('QUEUED'))).toThrow(TypeError);
    expect(eligibilityOf(promotionalNotification('QUEUED'), facts(), 'test')).toEqual({
      eligible: true,
    });
    expect(eligibilityOf(promotionalNotification('QUEUED'), { mode: 'OFF' }, 'test')).toEqual(
      refused('PROMOTIONAL_DELIVERY_OFF'),
    );
    expect(eligibilityOf(notification('QUEUED'), eligibleFacts(), 'test')).toEqual({
      eligible: true,
    });
  });
});

describe('D-9, D-13: a MARKETING suppression stops promotional notices only', () => {
  test('the transactional recheck ignores a MARKETING suppression and still honours ALL', () => {
    const n = notification('QUEUED');
    expect(deliveryEligibility(n, eligibleFacts({ suppressions: [marketing()] }), 'test')).toEqual({
      eligible: true,
    });
    expect(
      deliveryEligibility(n, eligibleFacts({ suppressions: [suppression()] }), 'test'),
    ).toEqual(refused('SUPPRESSED'));
    expect(
      deliveryEligibility(n, eligibleFacts({ suppressions: [marketing(), suppression()] }), 'test'),
    ).toEqual(refused('SUPPRESSED'));
  });

  test('the transactional recheck refuses a promotional notice outright (D-13: the rules never mix)', () => {
    expect(() =>
      deliveryEligibility(promotionalNotification('QUEUED'), eligibleFacts(), 'test'),
    ).toThrow(TypeError);
  });
});

describe('D-6: how a send settles from its notices', () => {
  const refusedNotice = (channel: 'IN_APP' | 'EMAIL' = 'IN_APP') =>
    promotionalNotification('FAILED_FINAL', { channel, finalReason: 'NOT_ELIGIBLE' });
  const brokenNotice = (channel: 'IN_APP' | 'EMAIL' = 'EMAIL') =>
    promotionalNotification('FAILED_FINAL', { channel, finalReason: 'RETRY_BUDGET_EXHAUSTED' });
  const deliveredNotice = (channel: 'IN_APP' | 'EMAIL' = 'IN_APP') =>
    promotionalNotification('DELIVERED', { channel });

  test('DELIVERED as soon as any notice is delivered, whatever the sibling still does', () => {
    expect(settlementOf([deliveredNotice()])).toBe('DELIVERED');
    expect(
      settlementOf([deliveredNotice(), promotionalNotification('QUEUED', { channel: 'EMAIL' })]),
    ).toBe('DELIVERED');
    expect(settlementOf([deliveredNotice(), refusedNotice('EMAIL')])).toBe('DELIVERED');
    expect(settlementOf([brokenNotice('IN_APP'), deliveredNotice('EMAIL')])).toBe('DELIVERED');
  });

  test('REFUSED only once every notice ended FAILED_FINAL with NOT_ELIGIBLE', () => {
    expect(settlementOf([refusedNotice()])).toBe('REFUSED');
    expect(settlementOf([refusedNotice(), refusedNotice('EMAIL')])).toBe('REFUSED');
  });

  test('FAILED once every notice ended and any one failed for a technical reason (mixed is FAILED)', () => {
    expect(settlementOf([brokenNotice()])).toBe('FAILED');
    expect(settlementOf([refusedNotice(), brokenNotice()])).toBe('FAILED');
    expect(
      settlementOf([
        promotionalNotification('FAILED_FINAL', {
          channel: 'EMAIL',
          finalReason: 'FAILURE_PERMANENT',
        }),
      ]),
    ).toBe('FAILED');
  });

  test('nothing settles while a notice can still move, or with no notice at all (G-ENG-007-4)', () => {
    expect(settlementOf([])).toBeUndefined();
    for (const state of ['CREATED', 'QUEUED', 'SENT', 'FAILED', 'RETRYING'] as const) {
      expect(
        settlementOf([refusedNotice(), promotionalNotification(state, { channel: 'EMAIL' })]),
        state,
      ).toBeUndefined();
    }
  });
});
