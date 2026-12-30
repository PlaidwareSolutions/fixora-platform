import { describe, expect, it } from 'vitest';

import {
  OTHER,
  PAY,
  PRICE,
  WO,
  AT,
  paymentBody,
  scopeBody,
  statusBody,
  usd,
} from './fixtures.test-support';
import { formatAmount, readAmount, readPrice } from './money';
import { parseAuthorizedScope, parsePayment, parsePaymentStatus } from './read';

describe('FIX-HO-013 D-17: money is read by @fixora/money and formatted, never computed', () => {
  it('reads a price whose lines sum exactly to its total, lines in a fixed order', () => {
    const price = readPrice(PRICE);
    expect(price?.lines.map((l) => l.kind)).toEqual(['LABOR', 'MATERIALS']);
    expect(price === undefined ? '' : formatAmount(price.total)).toBe('$185.50');
  });

  it('refuses a price that does not add up, mixes currencies, repeats a kind, is zero or carries more fields', () => {
    expect(readPrice({ ...PRICE, total: usd(18551) })).toBeUndefined();
    expect(
      readPrice({
        total: usd(100),
        lines: [{ kind: 'LABOR', amount: { amount_minor: 100, currency: 'EUR' } }],
      }),
    ).toBeUndefined();
    expect(
      readPrice({
        total: usd(200),
        lines: [
          { kind: 'LABOR', amount: usd(100) },
          { kind: 'LABOR', amount: usd(100) },
        ],
      }),
    ).toBeUndefined();
    expect(
      readPrice({ total: usd(0), lines: [{ kind: 'LABOR', amount: usd(0) }] }),
    ).toBeUndefined();
    expect(readPrice({ ...PRICE, fee: usd(1) })).toBeUndefined();
    expect(
      readPrice({ total: usd(100), lines: [{ kind: 'TIP', amount: usd(100) }] }),
    ).toBeUndefined();
  });

  it('formats at the currency exponent from the exact decimal, never a binary number (M-16)', () => {
    const big = readAmount({ amount_minor: 9007199254740991, currency: 'USD' });
    expect(big === undefined ? '' : formatAmount(big)).toBe('$90,071,992,547,409.91');
    const even = readAmount(usd(12500));
    expect(even === undefined ? '' : formatAmount(even)).toBe('$125.00');
    expect(readAmount(usd(100), 'EUR')).toBeUndefined();
    expect(readAmount({ amount_minor: 1.5, currency: 'USD' })).toBeUndefined();
    expect(readAmount({ amount_minor: '100', currency: 'USD' })).toBeUndefined();
  });
});

describe('FIX-HO-013 D-3: the payment status allowlist', () => {
  it('reads no payment, or the newest payment as id and state', () => {
    expect(parsePaymentStatus(statusBody(null), WO)).toEqual({ kind: 'none' });
    expect(parsePaymentStatus(statusBody({ state: 'AUTHORIZED' }), WO)).toEqual({
      kind: 'payment',
      id: PAY,
      state: 'AUTHORIZED',
      version: 2,
      raise: null,
      chargedBeside: [],
    });
  });

  it('G-HO-013-H5-1: a new hold in place of the earlier one, also when only the hold ran out', () => {
    const read = (raise: unknown, newHold: unknown) => {
      const answer = parsePaymentStatus(statusBody({ state: 'AUTHORIZED', raise, newHold }), WO);
      return answer.kind === 'payment' ? answer.raise : answer.kind;
    };
    const more = { reason: 'NEW_TOTAL', standing: 'NEEDED', both_holds_may_show: true };
    expect(read('NEEDED', more)).toEqual({
      standing: 'NEEDED',
      paymentId: PAY,
      version: 2,
      newHold: { reason: 'NEW_TOTAL', bothMayShow: true },
    });
    const ranOut = { reason: 'HOLD_RAN_OUT', standing: 'WAITING', both_holds_may_show: false };
    expect(read(null, ranOut)).toMatchObject({
      standing: 'WAITING',
      newHold: { reason: 'HOLD_RAN_OUT', bothMayShow: false },
    });
    for (const card of ['EARLIER_CARD', 'ENTERED_CARD', 'BOTH_CARDS']) {
      expect(read('NOT_RAISED', { ...more, method_not_accepted: card })).toMatchObject({
        newHold: { cardNotAccepted: card },
      });
    }
    // a word this page does not know changes nothing about what it offers
    expect(read('NEEDED', { ...more, method_not_accepted: 'OTHER' })).toMatchObject({
      newHold: { reason: 'NEW_TOTAL', bothMayShow: true },
    });
    // the page must say that two holds may show before the person asks, so it guesses nothing here
    for (const bad of [
      { ...more, both_holds_may_show: undefined },
      { ...more, reason: 'OTHER' },
      { ...more, standing: 'DONE' },
      'NEW_TOTAL',
    ]) {
      expect(read('NEEDED', bad)).toBe('unreadable');
    }
  });

  it('H-5: an answer without `hold_raise` (an older API) offers nothing and stays readable', () => {
    const older: Record<string, unknown> = { ...statusBody({ state: 'AUTHORIZED' }).payment };
    delete older.hold_raise;
    delete older.hold_replacement;
    expect(parsePaymentStatus({ work_order_id: WO, payment: older }, WO)).toEqual({
      kind: 'payment',
      id: PAY,
      state: 'AUTHORIZED',
      version: 2,
      raise: null,
      chargedBeside: [],
    });
  });

  it('a body for another work order, an unknown state or a bad id is unreadable', () => {
    expect(parsePaymentStatus(statusBody(null, OTHER), WO).kind).toBe('unreadable');
    expect(parsePaymentStatus(statusBody({ state: 'SUCCEEDED' }), WO).kind).toBe('unreadable');
    expect(parsePaymentStatus(statusBody({ state: 'CREATED', id: 'x' }), WO).kind).toBe(
      'unreadable',
    );
    expect(parsePaymentStatus('nope', WO).kind).toBe('unreadable');
  });
});

describe('FIX-HO-013 D-3: the payment allowlist', () => {
  it('copies the state, version, holds (oldest first), the capture, refunds and whether a request waits', () => {
    const answer = parsePayment(
      paymentBody({
        state: 'PARTIALLY_REFUNDED',
        holds: [12500, 18550],
        capture: 18550,
        refunds: [{ minor: 5000, completed: true }],
        requests: ['RESOLVED', 'WAITING'],
      }),
      PAY,
      WO,
    );
    expect(answer.kind).toBe('payment');
    if (answer.kind !== 'payment') return;
    expect(answer.view.state).toBe('PARTIALLY_REFUNDED');
    expect(answer.view.version).toBe(2);
    expect(answer.view.holds.map((h) => formatAmount(h.amount))).toEqual(['$125.00', '$185.50']);
    expect(answer.view.capture === null ? '' : formatAmount(answer.view.capture.amount)).toBe(
      '$185.50',
    );
    expect(answer.view.refunds.map((r) => [formatAmount(r.amount), r.completed])).toEqual([
      ['$50.00', true],
    ]);
    expect(answer.view.waiting).toBe(true);
  });

  it('copies nothing but the allowlist: no provider reference, token or card field leaves it', () => {
    const body = {
      ...paymentBody({ state: 'AUTHORIZED', holds: [100] }),
      provider_reference: 'pi_secret_ref',
      client_secret: 'pi_123_secret_456',
      card_last4: '4242',
    };
    const answer = parsePayment(body, PAY, WO);
    const text = JSON.stringify(answer, (_k, v: unknown) =>
      typeof v === 'bigint' ? v.toString() : v,
    );
    expect(text).not.toMatch(/pi_|secret|4242|provider|operation|scope_version/);
  });

  it('FIX-COM-005 box 4: the charge for unfinished work is read whole or not at all', () => {
    const of = (body: unknown) => {
      const answer = parsePayment(body, PAY, WO);
      return answer.kind === 'payment' ? answer.view.unfinishedCharge : 'unreadable';
    };
    const body = paymentBody({ state: 'CAPTURED', capture: 4000, unfinished: { minor: 4000 } });
    const { unfinished_work_charge: charge, ...older } = body;
    expect(of(body)).toEqual({
      amount: expect.objectContaining({ currency: 'USD' }) as unknown,
      chargedFor: 'WORK',
      decidedAt: AT,
    });
    // a charge nobody decided is read as well, and told apart
    expect(of({ ...body, unfinished_work_charge: { ...charge, charged_for: null } })).toMatchObject(
      {
        chargedFor: null,
        decidedAt: AT,
      },
    );
    // an API older than this page sends no such field
    expect(of(older)).toBeNull();
    for (const bad of [
      { ...charge, charged_for: 'TRAVEL' },
      { ...charge, charged_for: undefined },
      { ...charge, decided_at: 'yesterday' },
      { ...charge, amount: { amount_minor: 4000, currency: 'EUR' } },
      { ...charge, amount: undefined },
      'yes',
    ]) {
      expect(of({ ...body, unfinished_work_charge: bad })).toBe('unreadable');
    }
  });

  it('G-COM-005-16: a charge that is not the ordinary one is read whole or not at all', () => {
    const of = (body: unknown) => {
      const answer = parsePayment(body, PAY, WO);
      return answer.kind === 'payment' ? answer.view.difference : 'unreadable';
    };
    const difference = { reason: 'APPROVED_PRICE', authorized: 18550, owed: 1450 };
    const body = paymentBody({ state: 'CAPTURED', capture: 20000, difference });
    const { charge_difference: wire, ...older } = body;
    expect(of(body)).toEqual({
      reason: 'APPROVED_PRICE',
      authorized: expect.objectContaining({ currency: 'USD' }) as unknown,
      owedBack: expect.objectContaining({ currency: 'USD' }) as unknown,
      undecided: false,
      otherCharged: false,
    });
    // everything was given back
    expect(of({ ...body, charge_difference: { ...wire, owed_back: usd(0) } })).toMatchObject({
      owedBack: null,
    });
    // an API older than this page sends no such field
    expect(of(older)).toBeNull();
    for (const bad of [
      { ...wire, reason: 'TIP' },
      { ...wire, dispute_undecided: undefined },
      { ...wire, other_payment_charged: 'no' },
      { ...wire, authorized: usd(0) },
      { ...wire, authorized: undefined },
      { ...wire, owed_back: usd(-1) },
      { ...wire, owed_back: { amount_minor: 1450, currency: 'EUR' } },
      { ...wire, owed_back: null },
      'yes',
    ]) {
      expect(of({ ...body, charge_difference: bad })).toBe('unreadable');
    }
    // no charge is recorded, so nothing can differ from it
    expect(of({ ...body, capture: null })).toBe('unreadable');
  });

  it('G-COM-005-16: what the bank gave back is read whole; an API older than this page says nothing of it', () => {
    const of = (body: unknown) => {
      const answer = parsePayment(body, PAY, WO);
      return answer.kind === 'payment' ? answer.view.bankReturn : 'unreadable';
    };
    const body = paymentBody({ state: 'CAPTURED', capture: 20000, bankReturn: 700 });
    const { dispute_return: wire, ...older } = body;
    expect(of(body)).toMatchObject({ undecided: false, amount: { currency: 'USD' } });
    expect(of({ ...body, dispute_return: { ...wire, amount: usd(0) } })).toEqual({
      undecided: false,
      amount: null,
    });
    expect(of(paymentBody({ state: 'CAPTURED', capture: 20000, bankReturn: 'undecided' }))).toEqual(
      { undecided: true, amount: null },
    );
    expect(of({ ...body, dispute_return: null })).toBeNull();
    expect(of(older)).toBeNull();
    for (const bad of [
      { ...wire, undecided: undefined },
      { ...wire, amount: null },
      { ...wire, amount: usd(-1) },
      { ...wire, amount: { amount_minor: 1, currency: 'EUR' } },
      'yes',
    ]) {
      expect(of({ ...body, dispute_return: bad })).toBe('unreadable');
    }
  });

  it('G-COM-005-16: the payments charged beside the newest one are ids, or the status is unreadable', () => {
    const of = (beside: unknown) =>
      parsePaymentStatus(statusBody({ state: 'AUTHORIZED', beside }), WO);
    expect(of([OTHER])).toMatchObject({ kind: 'payment', id: PAY, chargedBeside: [OTHER] });
    for (const bad of [['x'], [null], 'x', { 0: OTHER }]) expect(of(bad).kind).toBe('unreadable');
  });

  it('another payment, another work order, an unknown state, another currency or a bad part is unreadable', () => {
    expect(parsePayment(paymentBody(), OTHER, WO).kind).toBe('unreadable');
    expect(parsePayment(paymentBody({ workOrderId: OTHER }), PAY, WO).kind).toBe('unreadable');
    expect(parsePayment(paymentBody({ state: 'PAID' }), PAY, WO).kind).toBe('unreadable');
    const euro = paymentBody({ holds: [100] });
    expect(
      parsePayment(
        {
          ...euro,
          authorizations: [
            { ...euro.authorizations[0], amount: { amount_minor: 100, currency: 'EUR' } },
          ],
        },
        PAY,
        WO,
      ).kind,
    ).toBe('unreadable');
    expect(parsePayment({ ...paymentBody(), requests: [{ status: 'DONE' }] }, PAY, WO).kind).toBe(
      'unreadable',
    );
    expect(parsePayment({ ...paymentBody(), refunds: null }, PAY, WO).kind).toBe('unreadable');
  });
});

describe('FIX-HO-013 D-3: the scope being authorized', () => {
  it('reads the current words and price, or no version, or a version without a price', () => {
    const priced = parseAuthorizedScope(scopeBody(), WO);
    expect(priced.kind === 'scope' ? priced.view?.text : undefined).toBe(
      'Clear the condensate line',
    );
    expect(
      priced.kind === 'scope' && priced.view?.price ? formatAmount(priced.view.price.total) : '',
    ).toBe('$185.50');
    expect(parseAuthorizedScope(scopeBody({ current: false }), WO)).toEqual({
      kind: 'scope',
      view: null,
    });
    const unpriced = parseAuthorizedScope(scopeBody({ priced: false }), WO);
    expect(unpriced.kind === 'scope' ? unpriced.view?.price : 'x').toBeNull();
  });

  it('another work order or a price that does not add up is unreadable (never a partial amount)', () => {
    expect(parseAuthorizedScope(scopeBody({ workOrderId: OTHER }), WO).kind).toBe('unreadable');
    const body = scopeBody();
    const bad = { ...body, current: { ...body.current, price: { ...PRICE, total: usd(1) } } };
    expect(parseAuthorizedScope(bad, WO).kind).toBe('unreadable');
  });
});
