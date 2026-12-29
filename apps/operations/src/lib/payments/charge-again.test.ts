import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { chargeNotMade, latestHold } from './charge-again';
import { type Intent, intent, payment, usd } from './fixtures';
import { PAYMENT_STATE } from './labels';
import type { PaymentState } from './offer';

/** When "charge again" is shown (FIX-OPSW-008): from the fields the server sent, with no rule of its own. */
const TABLES = readFileSync(
  join(
    import.meta.dirname,
    '../../../../../domains/commerce/src/domain/state-machines/transitions.ts',
  ),
  'utf8',
);
// the server never publishes the two states of a freed hold (G-COM-004-1 step 3)
const STATES = (Object.keys(PAYMENT_STATE) as PaymentState[]).filter(
  (state) => state !== 'VOID_PENDING' && state !== 'VOIDED',
);

const answered = (status: Intent['provider_answer']['status'], change: Partial<Intent> = {}) =>
  intent({
    resolution: 'RECONCILIATION',
    provider_answer: { status, amount: null, needs_confirmation: false },
    ...change,
  });
const shown = (...intents: Intent[]) =>
  chargeNotMade(payment({ state: 'CAPTURE_PENDING', intents }))?.operation_id;

describe('charge the card again', () => {
  it('only in the states Commerce allows it in', () => {
    const allowed = /retryDeclinedCapture: Object\.freeze\(\[([^\]]+)\]/.exec(TABLES)?.[1] ?? '';
    const intents = [answered('DECLINED')];
    expect(STATES.filter((state) => chargeNotMade(payment({ state, intents })))).toEqual(
      [...allowed.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]),
    );
  });

  it.each([
    ['DECLINED', true],
    ['NOT_APPLIED', true],
    // over without ever being sent: Fixora held it back (FIX-COM-005 box 4)
    ['NOT_ASKED', true],
    ['IN_PROGRESS', false],
    ['PENDING', false],
    ['UNKNOWN', false],
    ['CONFIRMED', false],
  ] as const)('the newest charge answered %s: shown %s', (status, expected) => {
    expect(shown(answered(status)) !== undefined).toBe(expected);
  });

  it('not while the request is open, and not once it was applied', () => {
    expect(shown(answered('DECLINED', { resolution: null }))).toBeUndefined();
    expect(shown(answered('DECLINED', { resolution: 'APPLIED' }))).toBeUndefined();
    expect(shown()).toBeUndefined();
  });

  it('the newest charge counts, whatever order the server sent; another command does not', () => {
    const first = answered('DECLINED', { operation_id: 'first' });
    const second = { operation_id: 'second', asked_at: '2026-12-20T12:00:00.000Z' };
    expect(shown(first, answered('DECLINED', second))).toBe('second');
    expect(shown(answered('DECLINED', second), first)).toBe('second');
    expect(shown(first, intent(second))).toBeUndefined();
    expect(shown(intent(second), first)).toBeUndefined();
    expect(shown(first, answered('UNKNOWN', { ...second, command: 'AuthorizePayment' }))).toBe(
      'first',
    );
    expect(shown(answered('DECLINED', { command: 'AuthorizePayment' }))).toBeUndefined();
  });

  it('the hold with the highest number', () => {
    const data = payment();
    const hold = data.authorizations[0];
    if (hold === undefined) throw new Error('fixture');
    const raised = { ...hold, sequence_number: 2, amount: usd(35000) };
    for (const authorizations of [
      [raised, hold],
      [hold, raised],
    ]) {
      expect(latestHold({ ...data, authorizations })?.amount).toEqual(usd(35000));
    }
    expect(latestHold({ ...data, authorizations: [] })).toBeUndefined();
  });
});
