import { describe, expect, test } from 'vitest';

import {
  OTHER_TEMPLATE_VERSION_ID,
  RETRY_POLICY,
  attempts,
  detailsOf,
  eligibleFacts,
  ineligibleFacts,
  notification,
  outcome,
  templateVersion,
} from './fixtures.test-support.js';
import {
  abandonRetry,
  deliveryOutcomeStep,
  dispatchNotification,
  failNotification,
  failureStep,
  queueNotification,
  recordDelivered,
  recordDeliveryFailed,
  resendNotification,
  retryStep,
  scheduleRetry,
} from './notification-operations.js';

/** Each row's guard (FIX-ENG-003 plan section 3 and decisions D-4 to D-10). */

const send = (outcomes: (string | null)[], overrides: Record<string, unknown> = {}) => ({
  templateVersion: templateVersion(),
  attempts: attempts(...outcomes),
  facts: eligibleFacts(),
  retryPolicy: RETRY_POLICY,
  ...overrides,
});
const pre = (work: () => unknown) => detailsOf(work);

describe('queueNotification (CREATED -> QUEUED)', () => {
  test('moves under the version read; a malformed notification is a TypeError', () => {
    expect(queueNotification(notification('CREATED')).change.state).toBe('QUEUED');
    expect(() => queueNotification({ ...notification(), state: 'READ' } as never)).toThrow(
      TypeError,
    );
    expect(() => queueNotification({ ...notification(), version: 0 })).toThrow(TypeError);
  });
});

describe('dispatchNotification (QUEUED -> SENT): the first attempt is handed over (D-4)', () => {
  test('needs exactly one attempt, open, and records it', () => {
    const result = dispatchNotification(notification('QUEUED'), send([null]));
    expect(result.change.state).toBe('SENT');
    expect(result.transition.deliveryAttemptId).toBe(attempts(null)[0]?.id);
  });

  test('no attempt, a closed latest attempt or an earlier attempt are refused with their precondition', () => {
    expect(pre(() => dispatchNotification(notification('QUEUED'), send([])))).toEqual({
      precondition: 'NO_ATTEMPT',
    });
    expect(pre(() => dispatchNotification(notification('QUEUED'), send(['UNKNOWN'])))).toEqual({
      precondition: 'NO_OPEN_ATTEMPT',
    });
    expect(
      pre(() => dispatchNotification(notification('QUEUED'), send(['FAILED_TRANSIENT', null]))),
    ).toEqual({ precondition: 'NOT_FIRST_ATTEMPT' });
  });

  test("attempts of another notification, a hole or a repeat are the caller's TypeError", () => {
    const foreign = attempts(null).map((a) => ({
      ...a,
      notificationId: OTHER_TEMPLATE_VERSION_ID,
    }));
    expect(() =>
      dispatchNotification(notification('QUEUED'), send([], { attempts: foreign })),
    ).toThrow(TypeError);
    const hole = attempts('FAILED_TRANSIENT', null).slice(1);
    expect(() =>
      dispatchNotification(notification('QUEUED'), send([], { attempts: hole })),
    ).toThrow(/without a hole/);
    const sparse = new Array(1) as unknown[];
    expect(() =>
      dispatchNotification(notification('QUEUED'), send([], { attempts: sparse })),
    ).toThrow(TypeError);
  });

  test('a template version other than its own is refused (invariant 4)', () => {
    expect(
      outcome(() =>
        dispatchNotification(
          notification('QUEUED'),
          send([null], { templateVersion: templateVersion({ id: OTHER_TEMPLATE_VERSION_ID }) }),
        ),
      ),
    ).toBe('ENGAGEMENT_TEMPLATE_VERSION_MISMATCH');
  });

  test('a recheck that refuses is ENGAGEMENT_DELIVERY_NOT_PERMITTED with its reason; nothing moves', () => {
    const refused = () =>
      dispatchNotification(notification('QUEUED'), send([null], { facts: ineligibleFacts() }));
    expect(outcome(refused)).toBe('ENGAGEMENT_DELIVERY_NOT_PERMITTED');
    expect(detailsOf(refused)).toEqual({ reason: 'SUPPRESSED' });
  });
});

describe('recordDelivered and recordDeliveryFailed (SENT -> DELIVERED, SENT -> FAILED; D-5)', () => {
  test('an exact DELIVERED outcome delivers, from the latest attempt', () => {
    expect(
      recordDelivered(notification('SENT'), { attempts: attempts('FAILED_TRANSIENT', 'DELIVERED') })
        .change.state,
    ).toBe('DELIVERED');
  });

  test('each failure code fails; DELIVERED is not a failure', () => {
    for (const code of ['FAILED_TRANSIENT', 'FAILED_PERMANENT']) {
      expect(
        recordDeliveryFailed(notification('SENT'), { attempts: attempts(code) }).change.state,
      ).toBe('FAILED');
      expect(
        pre(() => recordDelivered(notification('SENT'), { attempts: attempts(code) })),
      ).toEqual({ precondition: 'OUTCOME_NOT_DELIVERED' });
    }
    expect(
      pre(() => recordDeliveryFailed(notification('SENT'), { attempts: attempts('DELIVERED') })),
    ).toEqual({ precondition: 'OUTCOME_NOT_FAILED' });
  });

  test('no answer yet (null) is pending; UNKNOWN or an unmapped code is unresolved: both refuse both moves (review M1)', () => {
    for (const move of [recordDelivered, recordDeliveryFailed]) {
      expect(pre(() => move(notification('SENT'), { attempts: attempts(null) }))).toEqual({
        precondition: 'OUTCOME_PENDING',
      });
      for (const code of ['UNKNOWN', 'ACCEPTED', 'QUEUED_AT_PROVIDER']) {
        expect(pre(() => move(notification('SENT'), { attempts: attempts(code) }))).toEqual({
          precondition: 'OUTCOME_UNRESOLVED',
        });
      }
    }
    expect(pre(() => recordDelivered(notification('SENT'), { attempts: [] }))).toEqual({
      precondition: 'NO_ATTEMPT',
    });
  });

  test('NULL then DELIVERED: an open attempt waits, and the later answer recorded on it delivers (review M1)', () => {
    const sent = notification('SENT');
    expect(deliveryOutcomeStep(sent, attempts(null))).toEqual({
      operation: null,
      awaiting: 'AWAIT_ANSWER',
    });
    expect(deliveryOutcomeStep(sent, attempts('DELIVERED'))).toEqual({
      operation: 'recordDelivered',
    });
    expect(recordDelivered(sent, { attempts: attempts('DELIVERED') }).change.state).toBe(
      'DELIVERED',
    );
    // and NULL then a failure fails
    expect(deliveryOutcomeStep(sent, attempts('FAILED_TRANSIENT'))).toEqual({
      operation: 'recordDeliveryFailed',
    });
  });

  test('a terminal UNKNOWN is a dead end: never delivered, never failed, flagged for a person and kept SENT (review M1)', () => {
    const sent = notification('SENT');
    for (const code of ['UNKNOWN', 'NOT_IN_THE_VOCABULARY']) {
      expect(deliveryOutcomeStep(sent, attempts(code))).toEqual({
        operation: null,
        awaiting: 'NEEDS_PERSON',
        reason: 'OUTCOME_UNRESOLVED',
        escalate: true,
        deliveryAttemptId: attempts(code)[0]?.id,
      });
      expect(outcome(() => recordDelivered(sent, { attempts: attempts(code) }))).not.toBe(
        'DELIVERED',
      );
      expect(outcome(() => recordDeliveryFailed(sent, { attempts: attempts(code) }))).not.toBe(
        'FAILED',
      );
    }
    // nor permanently failed by the failure step: the latest attempt is not a failure
    expect(
      pre(() =>
        failNotification(notification('FAILED'), {
          attempts: attempts('UNKNOWN'),
          retryPolicy: RETRY_POLICY,
        }),
      ),
    ).toEqual({ precondition: 'OUTCOME_NOT_FAILED' });
  });

  test('deliveryOutcomeStep applies only to a SENT notice with an attempt', () => {
    const notApplicable = { operation: null, awaiting: 'NOT_APPLICABLE' };
    expect(deliveryOutcomeStep(notification('QUEUED'), attempts('DELIVERED'))).toEqual(
      notApplicable,
    );
    expect(deliveryOutcomeStep(notification('SENT'), [])).toEqual(notApplicable);
  });
});

describe('scheduleRetry and failNotification (FAILED -> RETRYING, FAILED -> FAILED_FINAL; D-7)', () => {
  const failed = notification('FAILED');
  const input = (codes: string[], retryPolicy: unknown = RETRY_POLICY) => ({
    attempts: attempts(...codes),
    retryPolicy,
  });

  test('a transient failure with budget left retries; failNotification is then refused', () => {
    expect(failureStep(failed, input(['FAILED_TRANSIENT']))).toEqual({
      operation: 'scheduleRetry',
    });
    expect(scheduleRetry(failed, input(['FAILED_TRANSIENT'])).change.state).toBe('RETRYING');
    // review m6: the record carries the configuration the decision used
    expect(scheduleRetry(failed, input(['FAILED_TRANSIENT'])).transition.retryPolicy).toEqual(
      RETRY_POLICY,
    );
    expect(pre(() => failNotification(failed, input(['FAILED_TRANSIENT'])))).toEqual({
      precondition: 'RETRY_STILL_ALLOWED',
    });
    expect(
      scheduleRetry(failed, input(['FAILED_TRANSIENT', 'FAILED_TRANSIENT'])).change.state,
    ).toBe('RETRYING');
  });

  test.each([
    ['a permanent failure', ['FAILED_PERMANENT'], RETRY_POLICY, 'FAILURE_PERMANENT'],
    ['no retry policy', ['FAILED_TRANSIENT'], null, 'RETRY_POLICY_UNCONFIGURED'],
    [
      'a malformed policy',
      ['FAILED_TRANSIENT'],
      { ...RETRY_POLICY, maxAttempts: 0 },
      'RETRY_POLICY_UNCONFIGURED',
    ],
    [
      'a policy with a bad name',
      ['FAILED_TRANSIENT'],
      { ...RETRY_POLICY, policyName: 'Retry' },
      'RETRY_POLICY_UNCONFIGURED',
    ],
    [
      'a policy with a negative budget',
      ['FAILED_TRANSIENT'],
      { ...RETRY_POLICY, maxAttempts: -1 },
      'RETRY_POLICY_UNCONFIGURED',
    ],
    [
      'a policy with an infinite budget',
      ['FAILED_TRANSIENT'],
      { ...RETRY_POLICY, maxAttempts: Infinity },
      'RETRY_POLICY_UNCONFIGURED',
    ],
    [
      'a policy with a fractional budget',
      ['FAILED_TRANSIENT'],
      { ...RETRY_POLICY, maxAttempts: 2.5 },
      'RETRY_POLICY_UNCONFIGURED',
    ],
    [
      'the budget spent',
      ['FAILED_TRANSIENT', 'FAILED_TRANSIENT', 'FAILED_TRANSIENT'],
      RETRY_POLICY,
      'RETRY_BUDGET_EXHAUSTED',
    ],
  ] as const)(
    '%s ends FAILED_FINAL with its reason and the escalation flag',
    (_name, codes, policy, reason) => {
      expect(failureStep(failed, input([...codes], policy))).toEqual({
        operation: 'failNotification',
        reason,
      });
      const result = failNotification(failed, input([...codes], policy));
      expect(result.change.state).toBe('FAILED_FINAL');
      expect(result.transition).toMatchObject({ finalReason: reason, escalate: true });
      expect(pre(() => scheduleRetry(failed, input([...codes], policy)))).toEqual({
        precondition: reason,
      });
    },
  );

  test('a FAILED notice whose latest attempt is not a failure is refused', () => {
    expect(pre(() => failNotification(failed, input(['UNKNOWN'])))).toEqual({
      precondition: 'OUTCOME_NOT_FAILED',
    });
    expect(pre(() => scheduleRetry(failed, { attempts: [], retryPolicy: RETRY_POLICY }))).toEqual({
      precondition: 'NO_ATTEMPT',
    });
  });
});

describe('resendNotification and abandonRetry (RETRYING -> SENT, RETRYING -> FAILED_FINAL; D-7, D-8)', () => {
  const retrying = notification('RETRYING');

  test('the retry is made after earlier failed attempts, with the recheck passing', () => {
    const result = resendNotification(retrying, send(['FAILED_TRANSIENT', null]));
    expect(result.change.state).toBe('SENT');
    expect(result.transition.deliveryAttemptId).toBe(attempts('X', null)[1]?.id);
    expect(retryStep(retrying, eligibleFacts())).toBe('resendNotification');
  });

  test('a resend needs an earlier attempt, every earlier one a transient failure, and an open latest one (review m2)', () => {
    expect(pre(() => resendNotification(retrying, send([null])))).toEqual({
      precondition: 'NO_EARLIER_ATTEMPT',
    });
    for (const code of ['UNKNOWN', 'FAILED_PERMANENT', 'DELIVERED']) {
      expect(pre(() => resendNotification(retrying, send([code, null])))).toEqual({
        precondition: 'EARLIER_ATTEMPT_NOT_TRANSIENT',
      });
    }
    expect(
      pre(() => resendNotification(retrying, send(['FAILED_PERMANENT', 'FAILED_TRANSIENT', null]))),
    ).toEqual({ precondition: 'EARLIER_ATTEMPT_NOT_TRANSIENT' });
    expect(pre(() => resendNotification(retrying, send(['FAILED_TRANSIENT'])))).toEqual({
      precondition: 'NO_OPEN_ATTEMPT',
    });
  });

  test('a resend takes the retry policy and is bounded by it (review m2)', () => {
    for (const retryPolicy of [null, { ...RETRY_POLICY, maxAttempts: 0 }]) {
      expect(
        pre(() => resendNotification(retrying, send(['FAILED_TRANSIENT', null], { retryPolicy }))),
      ).toEqual({ precondition: 'RETRY_POLICY_UNCONFIGURED' });
    }
    // three attempts under a budget of three: allowed; four: refused
    expect(
      resendNotification(retrying, send(['FAILED_TRANSIENT', 'FAILED_TRANSIENT', null])).change
        .state,
    ).toBe('SENT');
    expect(
      pre(() =>
        resendNotification(
          retrying,
          send(['FAILED_TRANSIENT', 'FAILED_TRANSIENT', 'FAILED_TRANSIENT', null]),
        ),
      ),
    ).toEqual({ precondition: 'RETRY_BUDGET_EXHAUSTED' });
  });

  test('a resend renders the same template version and rechecks (invariants 2 and 4)', () => {
    expect(
      outcome(() =>
        resendNotification(
          retrying,
          send(['FAILED_TRANSIENT', null], {
            templateVersion: templateVersion({ id: OTHER_TEMPLATE_VERSION_ID }),
          }),
        ),
      ),
    ).toBe('ENGAGEMENT_TEMPLATE_VERSION_MISMATCH');
    expect(
      outcome(() =>
        resendNotification(
          retrying,
          send(['FAILED_TRANSIENT', null], { facts: ineligibleFacts() }),
        ),
      ),
    ).toBe('ENGAGEMENT_DELIVERY_NOT_PERMITTED');
  });

  test('abandonRetry is taken exactly when the recheck refuses, flagged with both reasons', () => {
    const result = abandonRetry(retrying, { facts: ineligibleFacts() });
    expect(result.change.state).toBe('FAILED_FINAL');
    expect(result.transition).toMatchObject({
      finalReason: 'NOT_ELIGIBLE',
      eligibilityReason: 'SUPPRESSED',
      escalate: true,
    });
    expect(retryStep(retrying, ineligibleFacts())).toBe('abandonRetry');
    expect(pre(() => abandonRetry(retrying, { facts: eligibleFacts() }))).toEqual({
      precondition: 'STILL_ELIGIBLE',
    });
  });
});
