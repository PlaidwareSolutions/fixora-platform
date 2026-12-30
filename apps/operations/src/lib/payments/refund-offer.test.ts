import type { StaffPaymentResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { OPERATION_ID, READ_ID, intent, payment, refund, usd } from './fixtures';
import type { PaymentIntent } from './offer';
import { type Refund, alreadyListed, refundInWords, refundOffer } from './refund-offer';

/** The buttons of a refund that did not go through, as a table (FIX-OPSW-008, the refund buttons). */

const AT = '2026-12-20T11:00:00.000Z';
type Status = PaymentIntent['provider_answer']['status'];
type Found = NonNullable<PaymentIntent['provider_read']>['found'] | null;

const answer = (status: Status): PaymentIntent['provider_answer'] => ({
  status,
  amount: status === 'CONFIRMED' ? usd(5000) : null,
  needs_confirmation: false,
});
const read = (found: Found): PaymentIntent['provider_read'] =>
  found === null ? null : { id: READ_ID, found, read_at: AT };

function offerOf(one: Refund, request: Partial<PaymentIntent>) {
  const data: StaffPaymentResponse = payment({
    state: 'CAPTURED',
    refunds: [one],
    intents: [
      // the charge comes first: it is about no refund
      intent({ operation_id: READ_ID, resolution: 'RECONCILIATION' }),
      intent({ command: 'RefundPayment', refund_id: one.id, ...request }),
    ],
  });
  return refundOffer(data, one);
}

function offered(one: Refund, request: Partial<PaymentIntent>): string[] {
  const offer = offerOf(one, request);
  if (offer.request === undefined) return [];
  expect(offer.request.operation_id).toBe(OPERATION_ID);
  return (['again', 'withdraw', 'check', 'list', 'confirm'] as const).filter((name) => {
    const value = offer[name];
    return value !== false && value !== undefined;
  });
}

describe('a refund that is recorded as paid', () => {
  const paid = refund({ status: 'COMPLETED', completed_at: AT });
  const request = intent({ command: 'RefundPayment', refund_id: paid.id, resolution: 'APPLIED' });
  const asked = (operation?: string) =>
    refundOffer(
      payment({
        refunds: [paid],
        intents: [request],
        ...(operation === undefined ? {} : { refund_list_operation_id: operation }),
      }),
      paid,
    );

  it('offers a new look at the whole list only while the server names its request', () => {
    expect(asked()).toEqual({ request: undefined });
    expect(asked(READ_ID)).toEqual({ request: undefined });
    expect(asked(request.operation_id)).toMatchObject({
      list: true,
      check: false,
      again: false,
      withdraw: false,
    });
  });
});

describe('a refund whose request was closed with a person', () => {
  // the provider's answer, the latest read, what a waiting refund offers, what a given-up one offers
  it.each<[Status, Found, string[], string[]]>([
    ['NOT_ASKED', null, ['withdraw'], []],
    ['IN_PROGRESS', null, [], []],
    ['PENDING', null, ['check'], ['check']],
    ['NOT_APPLIED', null, ['again', 'check'], ['check']],
    ['NOT_APPLIED', 'DECLINED', ['again', 'check'], ['check']],
    ['NOT_APPLIED', 'SUCCEEDED', ['check', 'confirm'], ['check', 'confirm']],
    ['UNKNOWN', null, ['check'], ['check']],
    ['CONFIRMED', null, ['check'], ['check']],
    ['DECLINED', null, ['again', 'check'], ['check']],
    ['DECLINED', 'NOTHING', ['again', 'check'], ['check']],
    ['DECLINED', 'DECLINED', ['again', 'check'], ['check']],
    ['DECLINED', 'SUCCEEDED', ['check', 'confirm'], ['check', 'confirm']],
    ['UNKNOWN', 'NOTHING', ['check'], ['check']],
    ['UNKNOWN', 'DECLINED', ['check'], ['check']],
    ['UNKNOWN', 'SUCCEEDED', ['check', 'confirm'], ['check', 'confirm']],
  ])('%s, last read %s: waiting offers %j, given up offers %j', (status, found, waiting, over) => {
    const request = {
      resolution: 'RECONCILIATION' as const,
      provider_answer: answer(status),
      provider_read: read(found),
      refund_shown:
        found === 'SUCCEEDED'
          ? { amount: usd(5000), needs_second_person: false, read_by_user_id: 'reader' }
          : null,
    };
    expect(offered(refund(), request)).toEqual(waiting);
    expect(offered(refund({ failed_at: AT }), request)).toEqual(over);
  });

  it('the server says which amount was paid and who confirms it; an API without the field has the old rule', () => {
    const closed = {
      resolution: 'RECONCILIATION' as const,
      provider_answer: answer('DECLINED'),
      provider_read: read('SUCCEEDED'),
    };
    const shown = { amount: usd(3000), needs_second_person: true, read_by_user_id: 'reader' };
    expect(offerOf(refund(), { ...closed, refund_shown: shown })).toMatchObject({
      again: false,
      confirm: { amount: usd(3000), needsTwo: true, readByUserId: 'reader' },
    });
    // shown as paid, but nobody can confirm it now: ask again, and never send it again
    expect(offered(refund(), { ...closed, refund_shown: null })).toEqual(['check']);
    const old = Object.fromEntries(
      Object.entries(
        intent({ command: 'RefundPayment', refund_id: refund().id, ...closed }),
      ).filter(([name]) => name !== 'refund_shown'),
    ) as PaymentIntent;
    expect(refundOffer(payment({ refunds: [refund()], intents: [old] }), refund())).toMatchObject({
      confirm: { amount: old.amount, needsTwo: false },
    });
  });

  it('names the read that is confirmed', () => {
    const offer = offerOf(refund(), {
      resolution: 'RECONCILIATION',
      provider_answer: answer('DECLINED'),
      provider_read: read('SUCCEEDED'),
      refund_shown: { amount: usd(5000), needs_second_person: false, read_by_user_id: null },
    });
    expect(offer).toMatchObject({ confirm: { read: { id: READ_ID, read_at: AT } } });
  });
});

it.each<Status>([
  'NOT_ASKED',
  'IN_PROGRESS',
  'PENDING',
  'NOT_APPLIED',
  'UNKNOWN',
  'CONFIRMED',
  'DECLINED',
])('%s: nothing for a paid refund, an open request or an applied one', (status) => {
  const closed = {
    resolution: 'RECONCILIATION' as const,
    provider_answer: answer(status),
    provider_read: read('SUCCEEDED'),
  };
  expect(offered(refund({ status: 'COMPLETED', completed_at: AT }), closed)).toEqual([]);
  expect(offered(refund(), { ...closed, resolution: null })).toEqual([]);
  expect(offered(refund(), { ...closed, resolution: 'APPLIED' })).toEqual([]);
});

it('nothing when no request names the refund: one of the same amount is not taken for it', () => {
  expect(
    offered(refund(), {
      refund_id: READ_ID,
      amount: usd(5000),
      resolution: 'RECONCILIATION',
      provider_answer: answer('DECLINED'),
    }),
  ).toEqual([]);
});

it('says paid, given up or waiting; a given-up refund is never shown as waited for', () => {
  const at = (instant: string): string => `on ${instant.slice(0, 10)}`;
  expect(refundInWords(refund({ status: 'COMPLETED', completed_at: AT }), at)).toBe(
    'refunded on 2026-12-20',
  );
  expect(
    refundInWords(refund({ status: 'COMPLETED', completed_at: AT, asked_amount: usd(9000) }), at),
  ).toContain('Fixora asked for $90.00');
  expect(refundInWords(refund({ failed_at: AT }), at)).toBe(
    'given up on 2026-12-20, because it was sent again or withdrawn',
  );
  expect(refundInWords(refund({ failed_at: AT, taken_back: true }), at)).toBe(
    'not refunded: Fixora never asked for it, it failed at the provider, and its record was taken back on 2026-12-20',
  );
  expect(
    refundInWords(refund({ failed_at: AT, taken_back: true, in_question: true }), at),
  ).toContain('paid once more');
  expect(refundInWords(refund(), at)).toBe('asked for, not known to be refunded');
  expect(refundInWords(refund({ not_paid: 'OWED' }), at)).toBe(
    'did not go through, and the customer still has to get it',
  );
  expect(refundInWords(refund({ not_paid: 'OWED' }), at, true)).toBe('did not go through');
  expect(refundInWords(refund({ not_paid: 'CLOSED' }), at)).toBe(
    'did not go through, and a staff member closed it',
  );
  // it promises no more than the other refund does
  expect(refundInWords(refund({ not_paid: 'CLOSED', covered: true }), at)).toBe(
    'did not go through, and a newer refund counts in its place: see that one',
  );
  expect(refundInWords(refund({ not_paid: 'CLOSED', covered: true, given_back: true }), at)).toBe(
    'did not go through, and another refund gave this money back',
  );
  expect(refundInWords(refund({ not_paid: 'OWED', still_owed_amount: usd(3000) }), at)).toBe(
    'did not go through. Another refund gave back a part, and the customer still has to get $30.00: ask for a new refund of that amount',
  );
});

it('names the refunds the payment already lists; the one sent again and one given up are left out', () => {
  const one = refund();
  const other = refund({ id: OPERATION_ID, amount: usd(2000) });
  const of = (...refunds: Refund[]): StaffPaymentResponse => payment({ refunds });
  const warning = (text: string): string =>
    ` This payment already lists a refund of ${text}: confirm only if you mean another one.`;
  expect(alreadyListed(of())).toBe('');
  expect(alreadyListed(of(one, other))).toBe(warning('$50.00, and one of $20.00'));
  expect(alreadyListed(of(one), one)).toBe('');
  expect(alreadyListed(of(one, other), one)).toBe(warning('$20.00'));
  expect(alreadyListed(of(one, { ...other, failed_at: AT }), one)).toBe('');
  expect(alreadyListed(of({ ...one, failed_at: AT, taken_back: true }))).toBe('');
  // one that did not go through is no refund that the customer got
  expect(alreadyListed(of({ ...one, not_paid: 'OWED' }))).toBe('');
  expect(alreadyListed(of(one, { ...other, not_paid: 'OWED' }), one)).toBe('');
  // but a declined one can be sent again itself: another one beside it could pay twice
  const declined = payment({
    refunds: [{ ...one, not_paid: 'OWED' }],
    intents: [intent({ refund_id: one.id, provider_answer: answer('DECLINED') })],
  });
  expect(alreadyListed(declined)).toBe(warning('$50.00'));
});
