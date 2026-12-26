import { DATABASE_UNAVAILABLE } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { type AlertedCheck, CHECK_ALERT_SETTINGS, verdictOf } from './check-alerts.js';

/** G-COM-002-31: what a run of a scheduled check says about the check. */
const ran = (outcomes: Record<string, number>, interrupted = false) => ({ outcomes, interrupted });

describe('G-COM-002-31: how a run of a check counts', () => {
  test('the numbers are the ones the provider sweep already uses for one dispute', () => {
    expect(CHECK_ALERT_SETTINGS).toEqual({
      alertAfterFailures: 5,
      failureSpacingMs: 30 * 60 * 1000,
    });
  });

  test.each<[AlertedCheck, Record<string, number>]>([
    ['PAYMENT_REQUESTS', { failed: 1, handoff_failed: 1 }],
    // a step after the requests failed: no item says so
    ['PAYMENT_REQUESTS', { failed: 1 }],
    ['PAYMENT_REQUESTS', { failed: 2, item_sweep_advance_failed: 1 }],
    ['PAYMENT_REQUESTS', { payout_failed: 1 }],
    ['PAYMENT_REQUESTS', { payout_failed: 1, payout_handoff_failed: 1 }],
    ['PAYMENT_REQUESTS', { answer_failed: 1 }],
    ['PAYMENT_REQUESTS', { evaluation_failed: 1, evaluation_handoff_failed: 1 }],
    ['PROVIDER_REPORTS', { fact_failed: 1, fact_handoff_failed: 1 }],
    ['PROVIDER_REPORTS', { failed: 1, handoff_failed: 1 }],
  ])('%s: something failed and nobody was told: %j', (check, outcomes) => {
    expect(verdictOf(check, ran(outcomes))).toEqual({ kind: 'FAILED', code: 'CHECK_STEP_FAILED' });
    // being stopped afterwards does not hide it
    expect(verdictOf(check, ran(outcomes, true)).kind).toBe('FAILED');
  });

  test.each<[AlertedCheck, Record<string, number>]>([
    ['PAYMENT_REQUESTS', {}],
    ['PAYMENT_REQUESTS', { failed: 1, item_sweep_advance_failed: 1 }],
    ['PAYMENT_REQUESTS', { payout_failed: 1, payout_item_sweep_advance_failed: 1 }],
    // one payout is counted on its own and gets its own item
    ['PAYMENT_REQUESTS', { evaluation_failed: 3 }],
    ['PROVIDER_REPORTS', { fact_failed: 1, fact_awaiting_sweep_failed: 1 }],
    ['PROVIDER_REPORTS', { fact_failed: 1, fact_dispute_retried_later: 1 }],
    // the provider's silence is the other check's
    ['PROVIDER_REPORTS', { failed: 1, fee_read_failed: 1 }],
  ])('%s: the check works, and a person has the rest: %j', (check, outcomes) => {
    expect(verdictOf(check, ran(outcomes))).toEqual({ kind: 'WORKED' });
    // stopped halfway it did not show that everything works
    expect(verdictOf(check, ran(outcomes, true))).toEqual({ kind: 'UNDECIDED' });
  });

  test('a run that threw failed with its stable code, never with its message', () => {
    const error = new AppError(DATABASE_UNAVAILABLE);
    expect(verdictOf('PAYMENT_REQUESTS', { error })).toEqual({ kind: 'FAILED', code: error.code });
    expect(verdictOf('PROVIDER_REPORTS', { error: new Error('secret') })).toEqual({
      kind: 'FAILED',
      code: 'INTERNAL',
    });
    expect(verdictOf('PROVIDER_ANSWERS', { error })).toEqual({ kind: 'UNDECIDED' });
  });

  test('the provider: failed only when no question of the run was answered', () => {
    const of = (outcomes: Record<string, number>) => verdictOf('PROVIDER_ANSWERS', ran(outcomes));
    const silent = { kind: 'FAILED', code: 'PROVIDER_NOT_ANSWERING' };
    expect(of({ read_read_failed: 2 })).toEqual(silent);
    expect(of({ failed: 1, fee_read_failed: 1 })).toEqual(silent);
    // an old capture whose read failed goes to a person: that is still no answer
    expect(of({ failed: 1, fee_read_failed: 1, handed_unreadable: 1 })).toEqual(silent);
    for (const answer of ['read_resolved', 'read_unresolved', 'created', 'not_readable_yet']) {
      expect(of({ read_read_failed: 2, [answer]: 1 }), answer).toEqual({ kind: 'WORKED' });
    }
    // nothing was asked, or the fault is Fixora's own
    expect(of({})).toEqual({ kind: 'UNDECIDED' });
    expect(of({ failed: 1 })).toEqual({ kind: 'UNDECIDED' });
  });
});
