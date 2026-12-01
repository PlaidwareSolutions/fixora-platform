import { randomUUID } from 'node:crypto';

import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { isMintedChange } from './changes.js';
import {
  ATTRIBUTION,
  FRESHNESS,
  OUTCOMES,
  after,
  at,
  audienceRead,
  before,
  campaign,
  contactRead,
  evaluationFacts,
  minutes,
  observedEvent,
  recipient,
  run,
  sendFacts,
} from './fixtures.test-support.js';
import { evaluationStep, sendStep } from './recipient-facts.js';
import {
  evaluateRecipient,
  markEligible,
  markIneligible,
  recordConversion,
  recordSendFailure,
  recordSent,
  requestSend,
  sendDecision,
  suppressRecipient,
} from './recipient-operations.js';

/**
 * The evidence of every recipient edge (FIX-GROW-003 plan section 3, decisions D-5, D-7 to D-10).
 * AC-3: an uncertain consent or eligibility input yields `SUPPRESSED`, never `ELIGIBLE`.
 */

function refusal(run: () => unknown): { code: string; details: unknown } {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return { code: (error as AppError).code, details: (error as AppError).details };
  }
  throw new Error('expected a refusal');
}

const running = { campaign: campaign('RUNNING'), run: run('open') };

/** Contact reads that are unknown, failed or not authoritative. */
const UNCERTAIN_CONTACT: readonly [string, unknown, string][] = [
  ['missing', undefined, 'CONSENT_UNKNOWN'],
  ['a failed read', null, 'CONSENT_UNKNOWN'],
  ['a string', 'GRANTED', 'CONSENT_UNKNOWN'],
  ['no origin', { ...contactRead(), origin: undefined }, 'CONSENT_UNKNOWN'],
  ['an invalid instant', contactRead({ readAt: new Date('x') }), 'CONSENT_UNKNOWN'],
  ['no instant', contactRead({ readAt: undefined }), 'CONSENT_UNKNOWN'],
  ['an unknown consent value', contactRead({ marketingConsent: 'UNKNOWN' }), 'CONSENT_UNKNOWN'],
  ['a boolean consent', contactRead({ marketingConsent: true }), 'CONSENT_UNKNOWN'],
  ['an unknown preference', contactRead({ preference: 'MAYBE' }), 'CONSENT_UNKNOWN'],
  ['a missing suppression flag', contactRead({ suppressed: undefined }), 'CONSENT_UNKNOWN'],
  ['a cached copy', contactRead({ origin: 'CACHE' }), 'CONSENT_SOURCE_NOT_AUTHORITATIVE'],
  ['a model output', contactRead({ origin: 'MODEL_OUTPUT' }), 'CONSENT_SOURCE_NOT_AUTHORITATIVE'],
];

/** Audience reads that are unknown, failed or not authoritative (invariant 3). */
const UNCERTAIN_AUDIENCE: readonly [string, unknown, string][] = [
  ['missing', undefined, 'ELIGIBILITY_UNKNOWN'],
  ['a failed read', null, 'ELIGIBILITY_UNKNOWN'],
  ['a bare true', true, 'ELIGIBILITY_UNKNOWN'],
  ['a string match', audienceRead({ matchesAudience: 'true' }), 'ELIGIBILITY_UNKNOWN'],
  ['no instant', audienceRead({ readAt: null }), 'ELIGIBILITY_UNKNOWN'],
  ['no origin', { ...audienceRead(), origin: 7 }, 'ELIGIBILITY_UNKNOWN'],
  [
    'a model output saying eligible',
    audienceRead({ origin: 'MODEL_OUTPUT' }),
    'ELIGIBILITY_SOURCE_NOT_AUTHORITATIVE',
  ],
  [
    'an assistant suggestion',
    audienceRead({ origin: 'ASSISTANT_SUGGESTION' }),
    'ELIGIBILITY_SOURCE_NOT_AUTHORITATIVE',
  ],
];

describe('AC-3: an uncertain consent or eligibility input yields SUPPRESSED, never ELIGIBLE', () => {
  test.each(UNCERTAIN_CONTACT)('evaluation, contact read %s', (_name, contact, reason) => {
    const facts = evaluationFacts({ contact });
    expect(evaluationStep(facts)).toEqual({ operation: 'suppressRecipient', reason });
    const moved = evaluateRecipient(recipient('CANDIDATE'), facts);
    expect(moved.change).toMatchObject({ state: 'SUPPRESSED', reasonCode: reason });
    expect(refusal(() => markEligible(recipient('CANDIDATE'), facts))).toEqual({
      code: 'GROWTH_PRECONDITION_NOT_MET',
      details: { precondition: 'NOT_ELIGIBLE' },
    });
  });

  test.each(UNCERTAIN_AUDIENCE)('evaluation, audience read %s', (_name, audience, reason) => {
    const facts = evaluationFacts({ audience });
    expect(evaluationStep(facts)).toEqual({ operation: 'suppressRecipient', reason });
    expect(evaluateRecipient(recipient('CANDIDATE'), facts).change.state).toBe('SUPPRESSED');
    expect(() => markEligible(recipient('CANDIDATE'), facts)).toThrow(AppError);
  });

  test.each(UNCERTAIN_CONTACT)('send recheck, contact read %s', (_name, contact, reason) => {
    const facts = sendFacts({ contact });
    expect(sendStep(facts, at)).toEqual({ operation: 'suppressRecipient', reason });
    expect(sendDecision(recipient('ELIGIBLE'), running, facts, at).change).toMatchObject({
      state: 'SUPPRESSED',
      reasonCode: reason,
    });
    expect(() => requestSend(recipient('ELIGIBLE'), running, facts, at)).toThrow(AppError);
  });

  test('every fact missing at once: suppressed', () => {
    expect(evaluationStep({} as never).operation).toBe('suppressRecipient');
    expect(evaluationStep(null as never).operation).toBe('suppressRecipient');
    expect(sendStep({} as never, at).operation).toBe('suppressRecipient');
  });
});

describe('evaluation: CANDIDATE -> ELIGIBLE, INELIGIBLE or SUPPRESSED', () => {
  test('every fact known and permitting: ELIGIBLE', () => {
    const moved = markEligible(recipient('CANDIDATE'), evaluationFacts());
    expect(moved.change).toEqual({
      id: recipient('CANDIDATE').id,
      expectedState: 'CANDIDATE',
      state: 'ELIGIBLE',
      reasonCode: null,
      consentCheckedAt: null,
    });
    expect(isMintedChange(moved.change)).toBe(true);
  });

  test('a definite non-match: INELIGIBLE (OUTSIDE_AUDIENCE)', () => {
    const facts = evaluationFacts({ audience: audienceRead({ matchesAudience: false }) });
    expect(markIneligible(recipient('CANDIDATE'), facts).change).toMatchObject({
      state: 'INELIGIBLE',
      reasonCode: 'OUTSIDE_AUDIENCE',
    });
    expect(refusal(() => markIneligible(recipient('CANDIDATE'), evaluationFacts()))).toEqual({
      code: 'GROWTH_PRECONDITION_NOT_MET',
      details: { precondition: 'NOT_INELIGIBLE' },
    });
  });

  test('a refusing read: SUPPRESSED with its reason', () => {
    for (const [contact, reason] of [
      [contactRead({ marketingConsent: 'NOT_GRANTED' }), 'CONSENT_NOT_GRANTED'],
      [contactRead({ preference: 'OPTED_OUT' }), 'PREFERENCE_OPTED_OUT'],
      [contactRead({ suppressed: true }), 'SUPPRESSION_LISTED'],
    ] as const) {
      expect(
        suppressRecipient(recipient('CANDIDATE'), evaluationFacts({ contact }), at).change,
      ).toMatchObject({ state: 'SUPPRESSED', reasonCode: reason });
    }
    expect(refusal(() => suppressRecipient(recipient('CANDIDATE'), evaluationFacts(), at))).toEqual(
      { code: 'GROWTH_PRECONDITION_NOT_MET', details: { precondition: 'NOT_SUPPRESSED' } },
    );
  });

  test('OD-W9-05 placeholder: no active frequency policy suppresses every recipient', () => {
    for (const frequency of [undefined, null]) {
      expect(
        evaluateRecipient(recipient('CANDIDATE'), evaluationFacts({ frequency })).change,
      ).toMatchObject({
        state: 'SUPPRESSED',
        reasonCode: 'FREQUENCY_POLICY_UNDECIDED',
      });
    }
    for (const frequency of [
      { decision: 'PERMIT' },
      { policyName: 'x', policyVersion: 1 },
      'PERMIT',
    ]) {
      expect(evaluationStep(evaluationFacts({ frequency }))).toEqual({
        operation: 'suppressRecipient',
        reason: 'FREQUENCY_DECISION_UNKNOWN',
      });
    }
    expect(
      evaluationStep(
        evaluationFacts({ frequency: { policyName: 'x', policyVersion: 1, decision: 'DENY' } }),
      ),
    ).toEqual({ operation: 'suppressRecipient', reason: 'FREQUENCY_LIMIT_REACHED' });
  });
});

describe('invariant 2: requestSend, ELIGIBLE -> SEND_REQUESTED, with the read whose time the rule checks', () => {
  test('a fresh, authoritative, permitting read: the send is requested with the instant of the read', () => {
    const read = contactRead({ readAt: before(2) });
    const moved = requestSend(recipient('ELIGIBLE'), running, sendFacts({ contact: read }), at);
    expect(moved.change).toMatchObject({ state: 'SEND_REQUESTED', consentCheckedAt: before(2) });
    expect(moved.transition.consentCheckedAt).toEqual(before(2));
  });

  test('review m-4: the freshness bound is an input; absent or malformed refuses the send and the recipient stays ELIGIBLE', () => {
    for (const consentFreshness of [
      undefined,
      null,
      {},
      { maxReadAgeMs: minutes(5) },
      { ...FRESHNESS, maxReadAgeMs: -1 },
      { ...FRESHNESS, maxReadAgeMs: '300000' },
      { ...FRESHNESS, policyVersion: 0 },
    ]) {
      const facts = sendFacts({ consentFreshness });
      expect(sendStep(facts, at)).toEqual({
        operation: 'holdSend',
        reason: 'CONSENT_FRESHNESS_UNDECIDED',
      });
      const refused = {
        code: 'GROWTH_SEND_NOT_PERMITTED',
        details: { reason: 'CONSENT_FRESHNESS_UNDECIDED' },
      };
      expect(refusal(() => requestSend(recipient('ELIGIBLE'), running, facts, at))).toEqual(
        refused,
      );
      expect(refusal(() => sendDecision(recipient('ELIGIBLE'), running, facts, at))).toEqual(
        refused,
      );
      // no terminal SUPPRESSED either
      expect(refusal(() => suppressRecipient(recipient('ELIGIBLE'), facts, at))).toEqual({
        code: 'GROWTH_PRECONDITION_NOT_MET',
        details: { precondition: 'NOT_SUPPRESSED' },
      });
    }
  });

  test('a read older than the bound, or dated after the command, is read again: nothing moves', () => {
    for (const readAt of [before(6), before(60), after(1)]) {
      const facts = sendFacts({ contact: contactRead({ readAt }) });
      expect(sendStep(facts, at)).toEqual({ operation: 'rereadContact' });
      expect(refusal(() => requestSend(recipient('ELIGIBLE'), running, facts, at))).toEqual({
        code: 'GROWTH_PRECONDITION_NOT_MET',
        details: { precondition: 'CONSENT_READ_STALE' },
      });
    }
    // exactly at the bound is fresh
    const edge = sendFacts({ contact: contactRead({ readAt: before(5) }) });
    expect(sendStep(edge, at).operation).toBe('requestSend');
  });

  test('a fresh refusing read or frequency decision suppresses from ELIGIBLE', () => {
    for (const [overrides, reason] of [
      [{ contact: contactRead({ marketingConsent: 'NOT_GRANTED' }) }, 'CONSENT_NOT_GRANTED'],
      [{ contact: contactRead({ suppressed: true }) }, 'SUPPRESSION_LISTED'],
      [{ frequency: undefined }, 'FREQUENCY_POLICY_UNDECIDED'],
      [
        { contact: contactRead({ origin: 'MODEL_OUTPUT' }), consentFreshness: undefined },
        'CONSENT_SOURCE_NOT_AUTHORITATIVE',
      ],
    ] as const) {
      expect(
        suppressRecipient(recipient('ELIGIBLE'), sendFacts(overrides), at).change,
      ).toMatchObject({ state: 'SUPPRESSED', reasonCode: reason });
    }
  });

  test('decision D-7: a PAUSED (or any non-running) campaign requests nothing; the recipient stays ELIGIBLE', () => {
    for (const state of ['PAUSED', 'SCHEDULED', 'COMPLETED', 'CANCELLED'] as const) {
      expect(
        refusal(() =>
          requestSend(
            recipient('ELIGIBLE'),
            { campaign: campaign(state), run: run('open') },
            sendFacts(),
            at,
          ),
        ),
      ).toEqual({ code: 'GROWTH_SEND_NOT_PERMITTED', details: { reason: 'CAMPAIGN_NOT_RUNNING' } });
    }
    for (const kind of ['fresh', 'ended'] as const) {
      expect(
        refusal(() =>
          requestSend(
            recipient('ELIGIBLE'),
            { campaign: campaign('RUNNING'), run: run(kind) },
            sendFacts(),
            at,
          ),
        ),
      ).toEqual({ code: 'GROWTH_SEND_NOT_PERMITTED', details: { reason: 'RUN_NOT_OPEN' } });
    }
    expect(() =>
      requestSend(recipient('ELIGIBLE', { campaignRunId: randomUUID() }), running, sendFacts(), at),
    ).toThrow(TypeError);
  });
});

describe('Engagement outcomes: SENT only on exact acceptance, FAILED only on a definite refusal', () => {
  const AMBIGUOUS = [
    undefined,
    null,
    {},
    { kind: 'accepted' },
    { kind: 'TIMEOUT' },
    'ACCEPTED',
    202,
  ];

  test('ACCEPTED: SEND_REQUESTED -> SENT', () => {
    expect(recordSent(recipient('SEND_REQUESTED'), OUTCOMES.accepted).change.state).toBe('SENT');
    for (const outcome of [...AMBIGUOUS, OUTCOMES.refused, OUTCOMES.failed]) {
      expect(refusal(() => recordSent(recipient('SEND_REQUESTED'), outcome))).toEqual({
        code: 'GROWTH_PRECONDITION_NOT_MET',
        details: { precondition: 'OUTCOME_NOT_ACCEPTED' },
      });
    }
  });

  test('REFUSED or FAILED: SEND_REQUESTED -> FAILED with the reason; ambiguity moves nothing', () => {
    expect(recordSendFailure(recipient('SEND_REQUESTED'), OUTCOMES.refused).change).toMatchObject({
      state: 'FAILED',
      reasonCode: 'ENGAGEMENT_REFUSED',
    });
    expect(recordSendFailure(recipient('SEND_REQUESTED'), OUTCOMES.failed).change).toMatchObject({
      state: 'FAILED',
      reasonCode: 'ENGAGEMENT_FAILED',
    });
    for (const outcome of [...AMBIGUOUS, OUTCOMES.accepted]) {
      expect(refusal(() => recordSendFailure(recipient('SEND_REQUESTED'), outcome))).toEqual({
        code: 'GROWTH_PRECONDITION_NOT_MET',
        details: { precondition: 'OUTCOME_NOT_FAILED' },
      });
    }
  });
});

describe('recordConversion: SENT -> CONVERTED (OD-W9-10)', () => {
  test('no attribution rule is decided: refused, GROWTH_ATTRIBUTION_RULE_UNDECIDED', () => {
    for (const policy of [undefined, null, {}, { ...ATTRIBUTION, windowMs: undefined }]) {
      expect(refusal(() => recordConversion(recipient('SENT'), observedEvent(), policy)).code).toBe(
        'GROWTH_ATTRIBUTION_RULE_UNDECIDED',
      );
    }
  });

  test('with a rule: inside the window after the send converts; before the send or after the window does not', () => {
    const moved = recordConversion(recipient('SENT'), observedEvent(before(10)), ATTRIBUTION);
    expect(moved.change.state).toBe('CONVERTED');
    expect(moved.transition.attributionPolicy).toEqual({
      policyName: ATTRIBUTION.policyName,
      policyVersion: 1,
    });
    for (const occurredAt of [
      before(31),
      new Date(before(30).getTime() + ATTRIBUTION.windowMs + 1),
    ]) {
      expect(
        refusal(() => recordConversion(recipient('SENT'), observedEvent(occurredAt), ATTRIBUTION)),
      ).toEqual({
        code: 'GROWTH_PRECONDITION_NOT_MET',
        details: { precondition: 'OUTSIDE_ATTRIBUTION_WINDOW' },
      });
    }
  });
});
