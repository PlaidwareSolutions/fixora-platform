import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  classifyDeliveryAnswer,
  classifyTestAnswer,
  deliveryAnswerStep,
  readRetrySettings,
} from './answers.js';
import { isMintedChange } from './changes.js';
import {
  abandonDelivery,
  acknowledgeDelivery,
  dispatchDelivery,
  failDelivery,
  refuseDeliveryBeforeSend,
  resendDelivery,
  scheduleDeliveryRetry,
} from './delivery-operations.js';
import {
  ANSWERS,
  RETRY,
  deliverableFacts,
  delivery,
  entitlement,
  revokedEntitlement,
} from './fixtures.test-support.js';

function refusal(run: () => unknown): AppError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error('expected a refusal');
}

/** Every answer that is not a confirmed partner answer (AC-2; Constitution section 23). */
const NOT_CONFIRMED: readonly unknown[] = [
  ANSWERS.timeout,
  ANSWERS.lostAnswer,
  ANSWERS.invalidAnswer,
  ANSWERS.notDelivered,
  ANSWERS.rejected,
  { kind: 'ACKNOWLEDGED' },
  { kind: 'ACKNOWLEDGED', status: 301 },
  { kind: 'ACKNOWLEDGED', status: 500 },
  { kind: 'ACKNOWLEDGED', status: 200.5 },
  { kind: 'ACKNOWLEDGED', status: '200' },
  { kind: 'acknowledged', status: 200 },
  { kind: 'UNKNOWN' },
  { kind: 'REFUSED_BEFORE_SEND', reason: 'DESTINATION_REFUSED' },
  { status: 200 },
  'ACKNOWLEDGED',
  200,
  true,
  null,
  undefined,
];

describe('AC-2: a timeout, a lost answer or an unknown answer never produces ACKNOWLEDGED', () => {
  test('the classifier: CONFIRMED only for ACKNOWLEDGED with a 2xx status', () => {
    expect(classifyDeliveryAnswer(ANSWERS.acknowledged)).toBe('CONFIRMED');
    expect(classifyDeliveryAnswer({ kind: 'ACKNOWLEDGED', status: 200 })).toBe('CONFIRMED');
    expect(classifyDeliveryAnswer({ kind: 'ACKNOWLEDGED', status: 299 })).toBe('CONFIRMED');
    for (const answer of NOT_CONFIRMED) {
      expect(classifyDeliveryAnswer(answer), JSON.stringify(answer)).not.toBe('CONFIRMED');
    }
    expect(classifyDeliveryAnswer(ANSWERS.timeout)).toBe('AMBIGUOUS');
    expect(classifyDeliveryAnswer({ kind: 'UNKNOWN' })).toBe('AMBIGUOUS');
    expect(classifyDeliveryAnswer(null)).toBe('AMBIGUOUS');
  });

  test.each(NOT_CONFIRMED.map((a, i) => [`#${String(i)}`, a]))(
    'acknowledgeDelivery refuses %s and no step leads there',
    (_label, answer) => {
      const error = refusal(() => acknowledgeDelivery(delivery('SENT'), answer));
      expect(error.code).toBe('ECOSYSTEM_PRECONDITION_NOT_MET');
      expect(error.details).toEqual({ precondition: 'ANSWER_NOT_CONFIRMED' });
      for (const attempts of [1, 2, 3, 10]) {
        for (const settings of [RETRY, undefined]) {
          expect(deliveryAnswerStep(answer, attempts, settings).operation).not.toBe(
            'acknowledgeDelivery',
          );
        }
      }
    },
  );

  test('a timeout is retried with the same delivery id while attempts remain, else it ends', () => {
    const retried = scheduleDeliveryRetry(delivery('SENT'), ANSWERS.timeout, 1, RETRY);
    expect(retried.change.state).toBe('RETRYING');
    expect(retried.change.id).toBe(delivery('SENT').id);
    expect(retried.transition).toMatchObject({ answer: 'AMBIGUOUS', retrySettings: RETRY });
    const ended = failDelivery(delivery('SENT'), ANSWERS.timeout, 3, RETRY);
    expect(ended.change.state).toBe('FAILED_FINAL');
    expect(ended.transition).toMatchObject({
      answer: 'AMBIGUOUS',
      finalReason: 'RETRY_BUDGET_EXHAUSTED',
      escalate: true,
    });
  });
});

describe('the answer step (decision D-6)', () => {
  test('a definite refusal ends; no retry setting ends; attempts left retries', () => {
    expect(deliveryAnswerStep(ANSWERS.rejected, 1, RETRY)).toMatchObject({
      operation: 'failDelivery',
      finalReason: 'PARTNER_REJECTED',
    });
    expect(deliveryAnswerStep(ANSWERS.notDelivered, 1, undefined)).toMatchObject({
      operation: 'failDelivery',
      finalReason: 'RETRY_SETTINGS_UNCONFIGURED',
    });
    expect(deliveryAnswerStep(ANSWERS.notDelivered, 2, RETRY).operation).toBe(
      'scheduleDeliveryRetry',
    );
    expect(deliveryAnswerStep(ANSWERS.notDelivered, 3, RETRY)).toMatchObject({
      operation: 'failDelivery',
      finalReason: 'RETRY_BUDGET_EXHAUSTED',
    });
  });

  test('a malformed retry setting means no retry; no number is chosen here', () => {
    for (const bad of [{ maxAttempts: 0 }, { maxAttempts: -1 }, { maxAttempts: 2.5 }, {}, null]) {
      expect(readRetrySettings(bad)).toBeUndefined();
      expect(deliveryAnswerStep(ANSWERS.timeout, 1, bad).operation).toBe('failDelivery');
    }
    expect(() => deliveryAnswerStep(ANSWERS.timeout, 0, RETRY)).toThrow(TypeError);
  });

  test('scheduleDeliveryRetry and failDelivery each refuse when the other is due', () => {
    expect(
      refusal(() => scheduleDeliveryRetry(delivery('SENT'), ANSWERS.rejected, 1, RETRY)).details,
    ).toEqual({ precondition: 'RETRY_NOT_DUE' });
    expect(
      refusal(() => failDelivery(delivery('SENT'), ANSWERS.timeout, 1, RETRY)).details,
    ).toEqual({ precondition: 'RETRY_STILL_ALLOWED' });
    for (const run of [scheduleDeliveryRetry, failDelivery]) {
      expect(refusal(() => run(delivery('SENT'), ANSWERS.acknowledged, 1, RETRY)).details).toEqual({
        precondition: 'ANSWER_CONFIRMED',
      });
    }
  });

  test('the test-answer classifier: PASSED only for healthy exactly true', () => {
    expect(classifyTestAnswer({ healthy: true })).toBe('PASSED');
    for (const answer of [{ healthy: false }, { healthy: 'true' }, null, undefined, {}]) {
      expect(classifyTestAnswer(answer)).toBe('NOT_PASSED');
    }
  });
});

describe('attempts and pre-send refusals (decisions D-4, D-7)', () => {
  test('an attempt is recorded only under the recheck: integration operating, entitlement current', () => {
    const sent = dispatchDelivery(delivery('PENDING'), deliverableFacts());
    expect(sent.change.state).toBe('SENT');
    expect(isMintedChange(sent.change)).toBe(true);
    expect(resendDelivery(delivery('RETRYING'), deliverableFacts('DEGRADED')).change.state).toBe(
      'SENT',
    );
    for (const state of ['DRAFT', 'CONFIGURED', 'TESTING', 'FAILED', 'DISABLED'] as const) {
      const error = refusal(() => dispatchDelivery(delivery('PENDING'), deliverableFacts(state)));
      expect(error.code).toBe('ECOSYSTEM_DELIVERY_NOT_PERMITTED');
      expect(error.details).toEqual({ reason: 'INTEGRATION_NOT_OPERATING' });
    }
    const revoked = { ...deliverableFacts(), entitlement: revokedEntitlement() };
    expect(refusal(() => resendDelivery(delivery('RETRYING'), revoked)).details).toEqual({
      reason: 'ENTITLEMENT_NOT_CURRENT',
    });
  });

  test('facts of another integration are the caller TypeError', () => {
    const foreign = {
      integration: { id: '00000000-0000-4000-8000-000000000000', state: 'ACTIVE' as const },
      entitlement: entitlement(),
    };
    expect(() => dispatchDelivery(delivery('PENDING'), foreign)).toThrow(TypeError);
  });

  test('a pre-send refusal ends PENDING or RETRYING in FAILED_FINAL, flagged for a person', () => {
    for (const reason of ['DESTINATION_REFUSED', 'SECRET_UNAVAILABLE'] as const) {
      const ended = refuseDeliveryBeforeSend(delivery('PENDING'), reason);
      expect(ended.change.state).toBe('FAILED_FINAL');
      expect(ended.transition).toMatchObject({ finalReason: reason, escalate: true });
      expect(abandonDelivery(delivery('RETRYING'), reason).change.state).toBe('FAILED_FINAL');
    }
    expect(() =>
      refuseDeliveryBeforeSend(delivery('PENDING'), 'PARTNER_REJECTED' as never),
    ).toThrow(TypeError);
  });

  test('NOT_DELIVERABLE must be shown by the facts, never asserted', () => {
    const disabled = deliverableFacts('DISABLED');
    expect(
      refuseDeliveryBeforeSend(delivery('PENDING'), 'NOT_DELIVERABLE', disabled).change.state,
    ).toBe('FAILED_FINAL');
    expect(() => refuseDeliveryBeforeSend(delivery('PENDING'), 'NOT_DELIVERABLE')).toThrow(
      TypeError,
    );
    expect(
      refusal(() => abandonDelivery(delivery('RETRYING'), 'NOT_DELIVERABLE', deliverableFacts()))
        .details,
    ).toEqual({ precondition: 'STILL_DELIVERABLE' });
  });

  test('every move into FAILED_FINAL is flagged for a person (OD-W10-14 A)', () => {
    const moves = [
      failDelivery(delivery('SENT'), ANSWERS.rejected, 1, RETRY),
      refuseDeliveryBeforeSend(delivery('PENDING'), 'DESTINATION_REFUSED'),
      abandonDelivery(delivery('RETRYING'), 'SECRET_UNAVAILABLE'),
    ];
    for (const m of moves) {
      expect(m.transition.to).toBe('FAILED_FINAL');
      expect(m.transition.escalate).toBe(true);
    }
  });
});
