import { describe, expect, it } from 'vitest';

import { changes, outcomeOf, readRequest } from './request-view';
import { refusalOf } from './refusal';

const ID = '33333333-3333-4333-8333-333333333333';

describe('the state table (FIX-HO-008 D7)', () => {
  it.each([
    ['CREATED', 'matching'],
    ['MATCHING', 'matching'],
    ['OFFERING', 'matching'],
    ['MANUAL_DISPATCH', 'manual'],
    ['UNFULFILLED', 'none'],
    ['CANCELLED', 'cancelled'],
    ['ASSIGNED', 'moved_on'],
    ['SCHEDULED', 'moved_on'],
  ])('%s is %s', (state, outcome) => {
    expect(outcomeOf(state)).toBe(outcome);
  });

  it('a state the client does not know is neutral, never a guess', () => {
    for (const unknown of [
      'SOMETHING_NEW',
      '',
      'matching',
      'toString',
      '__proto__',
      4,
      null,
      undefined,
    ]) {
      expect(outcomeOf(unknown)).toBe('neutral');
    }
  });

  it('only a matching request refreshes by itself', () => {
    expect(changes('matching')).toBe(true);
    for (const o of ['manual', 'none', 'cancelled', 'moved_on', 'neutral'] as const) {
      expect(changes(o)).toBe(false);
    }
  });

  it('reads only the id and the state', () => {
    const view = readRequest({
      id: ID,
      state: 'MATCHING',
      state_changed_at: 'x',
      trade_code: 'T',
      postal_code: '77406',
      version: 1,
      price: '$1',
    });
    expect(view).toEqual({ id: ID, state: 'MATCHING', outcome: 'matching' });
    expect(readRequest({ id: 'x', state: 'MATCHING' })).toBeUndefined();
    expect(readRequest(null)).toBeUndefined();
  });
});

describe('the refusal table (FIX-HO-008 D6)', () => {
  const api = (code: string) =>
    ({
      kind: 'api',
      status: 422,
      code,
      message: 'IGNORED',
      retryable: false,
      details: {},
      correlationId: 'c',
    }) as const;
  it('reads the code, never the message', () => {
    expect(refusalOf(api('FULFILLMENT_WINDOWS_INVALID'))).toEqual({
      kind: 'windows',
      alternative: 'choose_again',
    });
    expect(refusalOf(api('FULFILLMENT_TRADE_NOT_BOOKABLE'))?.kind).toBe('trade');
    expect(refusalOf(api('FULFILLMENT_URGENCY_NOT_SUPPORTED'))?.kind).toBe('urgency');
    expect(refusalOf(api('FULFILLMENT_BOOKING_POLICY_UNAVAILABLE'))?.alternative).toBe('retry');
    expect(refusalOf(api('FULFILLMENT_PRECONDITION_NOT_MET'))?.alternative).toBe('waitlist');
    expect(refusalOf(api('SOMETHING_ELSE'))).toBeUndefined();
    expect(refusalOf({ kind: 'network', correlationId: 'c' })).toBeUndefined();
    expect(refusalOf(api('toString'))).toBeUndefined();
  });
});
