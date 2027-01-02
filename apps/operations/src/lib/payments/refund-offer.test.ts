import type { StaffPaymentResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { OPERATION_ID, READ_ID, intent, payment, refund, usd } from './fixtures';
import { type PaymentIntent, moneyOffer } from './offer';
import {
  type Refund,
  alreadyListed,
  feeAtProviderInWords,
  isDayGivenBack,
  outsideOffer,
  refundInWords,
  settleFirst,
  refundOffer,
} from './refund-offer';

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

describe('a refund that the provider answered with "pending" (G-COM-002-16)', () => {
  const open = (found: Found) =>
    offerOf(refund({}), {
      resolution: null,
      provider_answer: answer('PENDING'),
      provider_read: read(found),
      refund_shown:
        found === 'SUCCEEDED'
          ? { amount: usd(5000), needs_second_person: false, read_by_user_id: null }
          : null,
    });

  it('is confirmed as paid or as failed once a read shows that, and only waits before', () => {
    expect(open(null)).toEqual({ request: undefined });
    expect(open('NOTHING')).toEqual({ request: undefined });
    const none = { again: false, withdraw: false, check: false, list: false };
    expect(open('SUCCEEDED')).toMatchObject({ ...none, confirm: { read: { id: READ_ID } } });
    expect(open('SUCCEEDED')).not.toHaveProperty('notPaid');
    expect(open('DECLINED')).toMatchObject({
      ...none,
      confirm: undefined,
      notPaid: { id: READ_ID },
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
      confirm: { amount: usd(3000), needsTwo: true },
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
  // G-COM-005-49: at every refund that is owed the server says the same amount, and it is said once
  const overpaid = { not_paid: 'OWED', overpaid_amount: usd(3000) } as const;
  expect(alreadyListed(of({ ...one, ...overpaid }, { ...other, ...overpaid }))).toBe(
    ' The customer already got $30.00 on this payment beyond what was owed for other refunds. Check that before you give more money back.',
  );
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

describe('money given back another way (G-COM-005-40)', () => {
  const owed = { not_paid: 'OWED' as const };
  const record = (standing: 'WAITING' | 'REPLACED' | 'CONFIRMED' | 'WITHDRAWN') => ({
    id: READ_ID,
    standing,
    amount: usd(2000),
    given_back_on: '2026-12-22',
    reference: 'BOOK-17',
    proposed_by_user_id: OPERATION_ID,
    proposed_at: AT,
    confirmed_by_user_id: null,
    confirmed_at: null,
    withdrawn_by_user_id: null,
    withdrawn_at: null,
  });
  const offerFor = (
    one: Refund,
    status: Status = 'UNKNOWN',
    more: Partial<StaffPaymentResponse> = {},
    resolution: PaymentIntent['resolution'] = 'RECONCILIATION',
  ) =>
    outsideOffer(
      payment({
        refunds: [one],
        intents: [
          intent({
            command: 'RefundPayment',
            refund_id: one.id,
            resolution,
            provider_answer: answer(status),
          }),
        ],
        ...more,
      }),
      one,
    );

  it('is offered only for a refund that is still owed and was really sent', () => {
    expect(offerFor(refund(owed))).toEqual({ owed: usd(5000), waiting: undefined });
    expect(offerFor(refund({ ...owed, still_owed_amount: usd(3000) }))?.owed).toEqual(usd(3000));
    for (const one of [
      refund(),
      refund({ not_paid: 'CLOSED' }),
      refund({ ...owed, covered: true }),
    ])
      expect(offerFor(one)).toBeUndefined();
    for (const status of ['NOT_ASKED', 'IN_PROGRESS'] as const) {
      expect(offerFor(refund(owed), status)).toBeUndefined();
    }
    expect(offerFor(refund(owed), 'UNKNOWN', {}, null)).toBeUndefined();
    expect(offerFor(refund(owed), 'UNKNOWN', { intents: [] })).toBeUndefined();
    // the bank gave money back, or may have
    expect(
      offerFor(refund(owed), 'UNKNOWN', {
        dispute_return: { undecided: true, amount: usd(0) },
      }),
    ).toBeUndefined();
  });

  it('G-COM-005-47: one made by hand covers it: offered up to what the server says, and not while the bank decides', () => {
    const covered = refund({
      not_paid: 'CLOSED',
      covered: true,
      outside_limit_amount: usd(4000),
      covered_by_hand_amount: usd(4000),
    });
    expect(offerFor(covered)).toEqual({
      owed: usd(4000),
      waiting: undefined,
      madeByHand: { covered: usd(4000), stillOwed: undefined },
    });
    const partly = refund({
      ...owed,
      still_owed_amount: usd(1000),
      outside_limit_amount: usd(5000),
      covered_by_hand_amount: usd(4000),
    });
    expect(offerFor(partly)).toEqual({
      owed: usd(5000),
      waiting: undefined,
      madeByHand: { covered: usd(4000), stillOwed: usd(1000) },
    });
    expect(offerFor(covered, 'NOT_ASKED')).toBeUndefined();
    expect(
      offerFor(covered, 'UNKNOWN', { dispute_return: { undecided: true, amount: usd(0) } }),
    ).toBeUndefined();
    // a record that waits can still be confirmed, so it is not called uncounted
    const waits = refund({ ...covered, outside_records: [record('WAITING')] });
    expect(refundInWords(waits, () => 'then')).not.toContain('never confirmed');
  });

  it('beside an amount left aside for a dispute it leaves nothing for a second time', () => {
    const offer = (minor: number) =>
      moneyOffer(
        payment({
          state: 'PARTIALLY_REFUNDED',
          capture: { id: READ_ID, amount: usd(30000), captured_at: AT },
          dispute_return: { undecided: true, amount: usd(0) },
          dispute_left_aside: usd(20000),
          refunds: [
            refund({
              ...owed,
              given_back_outside: [{ amount: usd(minor), given_back_on: '2026-12-22' }],
            }),
          ],
        }),
      );
    expect(offer(9999)).toBe('refund');
    expect(offer(10000)).toBeUndefined();
  });

  it('names only the record that waits for a second person', () => {
    const of = (...records: ReturnType<typeof record>[]) =>
      offerFor(refund({ ...owed, outside_records: records }))?.waiting;
    expect(of(record('REPLACED'), record('WAITING'))?.standing).toBe('WAITING');
    expect(of(record('CONFIRMED'))).toBeUndefined();
    expect(of(record('WITHDRAWN'))).toBeUndefined();
  });

  it('a record that waits stays, whatever became of its refund, and holds every refund', () => {
    const waits = { outside_records: [record('WAITING')] };
    const at = (): string => 'then';
    const NOT_COUNTED =
      '. A record that $20.00 was given back another way on 2026-12-22 was never confirmed. Not counted: check whether the customer got this money twice';
    for (const one of [
      refund({ status: 'COMPLETED', completed_at: AT, ...waits }),
      refund({ not_paid: 'CLOSED', ...waits }),
      refund({ not_paid: 'CLOSED', covered: true, ...waits }),
    ]) {
      expect(offerFor(one)).toMatchObject({ owed: undefined, waiting: { standing: 'WAITING' } });
      expect(refundInWords(one, at)).toContain(NOT_COUNTED);
    }
    // while it is owed, a colleague can still confirm it
    const open = refund({ ...owed, ...waits });
    expect(refundInWords(open, at)).not.toContain('Not counted');
    expect(refundInWords(open, at, true)).toContain('Not counted');
    expect(settleFirst(payment({ refunds: [refund(), open] }))).toContain(
      'already got $20.00 another way on 2026-12-22',
    );
    for (const standing of ['CONFIRMED', 'WITHDRAWN', 'REPLACED'] as const) {
      const done = refund({ ...owed, outside_records: [record(standing)] });
      expect(settleFirst(payment({ refunds: [done] }))).toBeUndefined();
      expect(refundInWords(done, at, true)).not.toContain('Not counted');
    }
  });

  it('is named beside a new refund, as a whole or a part', () => {
    const given = { given_back_outside: [{ amount: usd(5000), given_back_on: '2026-12-22' }] };
    const whole = refund({ not_paid: 'CLOSED', covered: true, given_back: true, ...given });
    const said =
      ' Fixora already gave the customer $50.00 on 2026-12-22 another way than to the card: confirm only if you mean more money than that.';
    expect(alreadyListed(payment({ refunds: [whole] }))).toBe(said);
    expect(alreadyListed(payment({ refunds: [refund({ ...owed, ...given })] }))).toBe(said);
    expect(alreadyListed(payment({ refunds: [whole, refund({ id: OPERATION_ID })] }))).toBe(
      ` This payment already lists a refund of $50.00: confirm only if you mean another one.${said}`,
    );
  });

  it('takes a real day from the day of the refund to today', () => {
    const now = new Date('2026-12-23T01:00:00.000Z');
    const is = (typed: string): boolean => isDayGivenBack(typed, refund(), now);
    expect(['2026-12-19', '2026-12-20', '2026-12-23'].map(is)).toEqual([true, true, true]);
    expect(['', '2026-12-18', '2026-12-24', '2026-02-30', '22.12.2026'].map(is)).toEqual(
      Array.from({ length: 5 }, () => false),
    );
  });

  it('is said beside every state of the refund, with its amount and day', () => {
    const at = (): string => 'then';
    const outside = { given_back_outside: [{ amount: usd(2000), given_back_on: '2026-12-22' }] };
    const said = '. Given back another way than to the card: $20.00 on 2026-12-22';
    expect(refundInWords(refund({ ...owed, still_owed_amount: usd(3000), ...outside }), at)).toBe(
      `did not go through. A part was given back since, and the customer still has to get $30.00: ask for a new refund of that amount${said}`,
    );
    expect(
      refundInWords(
        refund({ not_paid: 'CLOSED', covered: true, given_back: true, ...outside }),
        at,
      ),
    ).toBe(`did not go through, and the money was given back since${said}`);
    // the provider said later that it was paid after all
    expect(refundInWords(refund({ completed_at: AT, ...outside }), at)).toBe(
      `refunded then${said}`,
    );
  });
});

it("says Fixora's fee in the provider's numbers (G-COM-005-41)", () => {
  const fee = (returned: number, kept: number) => ({
    provider_platform_fee: {
      taken_amount: usd(3000),
      returned_amount: usd(returned),
      kept_amount: usd(kept),
      read_at: AT,
    },
  });
  const at = () => 'today';
  expect(feeAtProviderInWords(payment(), at)).toBeUndefined();
  expect(feeAtProviderInWords(payment(fee(0, 3000)), at)).toBe(
    '$30.00 taken, and nothing of it went back to the company. As the provider showed it today.',
  );
  const back =
    '$30.00 taken. $5.00 of it went back to the company with refunds, so Fixora keeps $25.00. As the provider showed it today.';
  expect(feeAtProviderInWords(payment(fee(500, 2500)), at)).toBe(back);
  // a refund paid before that read is in those numbers; one paid later is not
  const paidAt = (completed_at: string) =>
    feeAtProviderInWords(payment({ ...fee(500, 2500), refunds: [refund({ completed_at })] }), at);
  expect(paidAt(AT)).toBe(back);
  expect(paidAt('2026-12-20T11:00:00.001Z')).toBe(`${back} A refund was paid since; check again.`);
  expect(
    feeAtProviderInWords(
      payment({ ...fee(500, 2500), refunds: [refund({ not_paid: 'OWED' })] }),
      at,
    ),
  ).toBe(
    `${back} When a refund does not go through after all, the part of the fee it sent back can stay with the company.`,
  );
});
