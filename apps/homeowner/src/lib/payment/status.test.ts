import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { PAY, WO, paymentBody } from './fixtures.test-support';
import type { ServicePayment } from './load';
import {
  HOLD_RAISES,
  NEW_HOLD_REASONS,
  type PaymentView,
  PAYMENT_STATES,
  parsePayment,
} from './read';
import {
  PAYMENT_POLL,
  NEW_HOLD_WORDS,
  RAISE_COPY,
  STATUS_COPY,
  copyKey,
  offerOf,
  paymentWordingShown,
  raiseCopyOf,
  refreshDelay,
} from './status';
import { readPrice } from './money';

const view = (o: Parameters<typeof paymentBody>[0]): PaymentView => {
  const answer = parsePayment(paymentBody(o), PAY, WO);
  if (answer.kind !== 'payment') throw new Error('fixture unreadable');
  return answer.view;
};
const price = readPrice({
  total: { amount_minor: 100, currency: 'USD' },
  lines: [{ kind: 'LABOR', amount: { amount_minor: 100, currency: 'USD' } }],
});
const data = (payment: PaymentView | null, priced = true, workMoves = true): ServicePayment => ({
  kind: 'payment',
  workOrderId: WO,
  workMoves,
  scope: { text: 'x', price: priced && price !== undefined ? price : null },
  payment,
  raise: null,
  earlier: [],
});

describe('FIX-HO-013 D-4: the status copy table', () => {
  it('has exactly one row per state of the published contract (a new state fails until placed)', () => {
    const spec = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, '../../../../../contracts/generated/api/openapi.json'),
        'utf8',
      ),
    ) as {
      components: { schemas: Record<string, { properties: { state: { enum: string[] } } }> };
    };
    const contract = spec.components.schemas.PaymentResponse?.properties.state.enum ?? [];
    expect([...PAYMENT_STATES].sort()).toEqual([...contract].sort());
    expect(Object.keys(STATUS_COPY).sort()).toEqual(
      [...contract, 'checking', 'chargeChecking'].sort(),
    );
  });

  it('AC-3, rule 1: a pending authorization reads "waiting" while a request waits, "a person is checking" once it was handed over; never authorized', () => {
    expect(copyKey(view({ state: 'AUTHORIZATION_PENDING', requests: ['WAITING'] }))).toBe(
      'AUTHORIZATION_PENDING',
    );
    expect(copyKey(view({ state: 'AUTHORIZATION_PENDING', requests: ['RESOLVED'] }))).toBe(
      'checking',
    );
    for (const key of ['AUTHORIZATION_PENDING', 'checking'] as const) {
      const copy = STATUS_COPY[key];
      expect(`${copy.title} ${copy.text}`).not.toMatch(/\bauthorized\b|charged|success/i);
    }
    expect(STATUS_COPY.checking.support).toBe(true);
    expect(STATUS_COPY.checking.text).toContain('Do not enter your card again');
  });

  it('a pending charge reads "waiting" while a request waits, "a person is checking" once a person has it', () => {
    const charging = (request: 'WAITING' | 'RESOLVED') =>
      copyKey(view({ state: 'CAPTURE_PENDING', requests: [request] }));
    expect(charging('WAITING')).toBe('CAPTURE_PENDING');
    expect(charging('RESOLVED')).toBe('chargeChecking');
  });

  it('AC-3: a decline says that no charge is recorded, offers a new card and names a person', () => {
    // not "Nothing was charged": a charge can be reported while the new card is refused (G-COM-005-24)
    expect(STATUS_COPY.AUTH_FAILED.text).toContain('Fixora has recorded no charge');
    expect(STATUS_COPY.AUTH_FAILED.text).not.toContain('Nothing was charged');
    expect(STATUS_COPY.AUTH_FAILED.support).toBe(true);
    expect(offerOf(data(view({ state: 'AUTH_FAILED' })))).toBe('retry');
  });
});

describe('FIX-HO-013 H-5: the words of raising the hold', () => {
  it('has exactly one row per word of the published contract', () => {
    const spec = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, '../../../../../contracts/generated/api/openapi.json'),
        'utf8',
      ),
    ) as {
      components: {
        schemas: {
          PaymentStatusResponse: {
            properties: {
              payment: {
                properties: {
                  hold_raise: { enum: (string | null)[] };
                  hold_replacement: { properties: { reason: { enum: string[] } } };
                };
              };
            };
          };
        };
      };
    };
    const { properties } = spec.components.schemas.PaymentStatusResponse.properties.payment;
    expect([...HOLD_RAISES, null]).toEqual(properties.hold_raise.enum);
    expect([...NEW_HOLD_REASONS]).toEqual(properties.hold_replacement.properties.reason.enum);
    expect(Object.keys(RAISE_COPY)).toEqual([...HOLD_RAISES]);
  });

  it('a button only where the server allows a request; a person is named where the way on may need one', () => {
    expect(HOLD_RAISES.filter((k) => RAISE_COPY[k].ask !== undefined)).toEqual([
      'NEEDED',
      'NOT_RAISED',
    ]);
    expect(HOLD_RAISES.filter((k) => RAISE_COPY[k].support)).toEqual(['NOT_RAISED', 'CHECKING']);
  });

  it('never says that money was charged, and names no amount', () => {
    for (const { text } of Object.values(RAISE_COPY)) {
      expect(text.replace(/Nothing was charged|never charges your card/, '')).not.toMatch(
        /charged|charges|paid|\$|\d/i,
      );
    }
    // only an open item means that a person was told; an outcome never learned is not "did not hold"
    expect(HOLD_RAISES.filter((k) => /person/i.test(RAISE_COPY[k].text))).toEqual(['CHECKING']);
    expect(RAISE_COPY.NOT_RAISED.text).toContain('no confirmation');
  });

  describe('G-HO-013-H5-1: a new hold in place of the earlier one', () => {
    const copy = (
      standing: (typeof HOLD_RAISES)[number],
      reason: (typeof NEW_HOLD_REASONS)[number] = 'NEW_TOTAL',
      bothMayShow = true,
    ) => raiseCopyOf({ standing, paymentId: PAY, version: 2, newHold: { reason, bothMayShow } });

    it('that two holds may show is said wherever a button is, and afterwards; never once the earlier one ran out', () => {
      for (const standing of HOLD_RAISES) {
        const { text, ask, askText = '', otherCard } = copy(standing);
        expect(`${text} ${askText}`, standing).toContain(NEW_HOLD_WORDS.twoHolds);
        const asks = standing === 'NEEDED' || standing === 'NOT_RAISED';
        expect([ask !== undefined, otherCard !== undefined], standing).toEqual([asks, asks]);
        const ranOut = copy(standing, 'HOLD_RAN_OUT', false);
        expect(`${ranOut.text} ${ranOut.askText ?? ''}`).not.toContain('both');
      }
    });

    it('a hold that ran out is never called held; no outcome but the open check names a person', () => {
      for (const reason of NEW_HOLD_REASONS) {
        for (const standing of HOLD_RAISES) {
          expect(copy(standing, reason, false).text).not.toMatch(/still holds|earlier hold stays/);
        }
      }
      expect(HOLD_RAISES.filter((k) => /person/i.test(copy(k).text))).toEqual(['CHECKING']);
      expect(copy('NOT_RAISED').text).toContain('no confirmation');
    });

    it('where the hold can be raised, the words stay as they were', () => {
      for (const standing of HOLD_RAISES) {
        expect(raiseCopyOf({ standing, paymentId: PAY, version: 2 })).toBe(RAISE_COPY[standing]);
      }
    });
  });
});

describe('FIX-HO-013 D-5: the offer follows the server state only', () => {
  it('start with a priced scope and no payment; authorize on CREATED; retry on AUTH_FAILED; nothing else', () => {
    expect(offerOf(data(null))).toBe('start');
    expect(offerOf(data(null, false))).toBe('none');
    expect(
      offerOf({
        kind: 'payment',
        workOrderId: WO,
        workMoves: true,
        scope: null,
        payment: null,
        raise: null,
        earlier: [],
      }),
    ).toBe('none');
    expect(offerOf(data(view({ state: 'CREATED' })))).toBe('authorize');
    for (const state of PAYMENT_STATES.filter((s) => s !== 'CREATED' && s !== 'AUTH_FAILED')) {
      expect(offerOf(data(view({ state }))), state).toBe('none');
    }
    expect(offerOf({ kind: 'inactive' })).toBe('none');
    // G-COM-004-1 step 3: the state then says only what is held; nothing is offered
    expect(offerOf(data(view({ state: 'CREATED', release: 'RELEASED' })))).toBe('none');
    expect(offerOf(data(view({ state: 'AUTHORIZED', release: 'PENDING' })))).toBe('none');
    expect(offerOf({ kind: 'unreadable' })).toBe('none');
    expect(offerOf({ kind: 'ended', past: [view({ state: 'CAPTURED' })] })).toBe('none');
  });
});

describe('FIX-HO-013 D-11: the server is read again while the payment can move', () => {
  it('5 s while a provider request waits; 60 s while it can move; never for CREATED, AUTH_FAILED or REFUNDED', () => {
    expect(
      refreshDelay(data(view({ state: 'AUTHORIZATION_PENDING', requests: ['WAITING'] }))),
    ).toBe(PAYMENT_POLL.waitingMs);
    for (const state of [
      'AUTHORIZATION_PENDING',
      'AUTHORIZED',
      'CAPTURE_PENDING',
      'CAPTURED',
      'PARTIALLY_REFUNDED',
      'DISPUTED',
    ]) {
      expect(refreshDelay(data(view({ state, requests: ['RESOLVED'] }))), state).toBe(
        PAYMENT_POLL.movingMs,
      );
    }
    for (const state of ['CREATED', 'AUTH_FAILED', 'REFUNDED']) {
      expect(refreshDelay(data(view({ state }))), state).toBeUndefined();
    }
    // G-COM-004-1 step 3: a hold being freed can still move; a freed one cannot
    expect(refreshDelay(data(view({ state: 'AUTHORIZED', release: 'PENDING' })))).toBe(
      PAYMENT_POLL.movingMs,
    );
    expect(refreshDelay(data(view({ release: 'RELEASED' })), true)).toBeUndefined();
    expect(refreshDelay(data(null))).toBe(PAYMENT_POLL.movingMs);
    expect(refreshDelay(data(null, true, false))).toBeUndefined();
    expect(refreshDelay({ kind: 'none' })).toBe(PAYMENT_POLL.movingMs);
    expect(refreshDelay({ kind: 'inactive' })).toBeUndefined();
    // FIX-COM-005 box 4: the charge of an ended job, as any other charge
    const ended = (...o: Parameters<typeof view>[0][]): ServicePayment => ({
      kind: 'ended',
      past: o.map(view),
    });
    expect(
      refreshDelay(
        ended({ state: 'REFUNDED' }, { state: 'CAPTURE_PENDING', requests: ['WAITING'] }),
      ),
    ).toBe(PAYMENT_POLL.waitingMs);
    expect(refreshDelay(ended({ state: 'CAPTURED' }))).toBe(PAYMENT_POLL.movingMs);
    expect(refreshDelay(ended({ state: 'REFUNDED' }))).toBeUndefined();
    // beside a current payment that nothing moves, an earlier one that moves is still read again
    const beside = data(view({ state: 'AUTH_FAILED' }));
    if (beside.kind !== 'payment') throw new Error('fixture');
    const with_ = (o: Parameters<typeof view>[0]): ServicePayment => ({
      ...beside,
      earlier: [view(o)],
    });
    expect(refreshDelay(with_({ state: 'REFUNDED' }))).toBeUndefined();
    expect(refreshDelay(with_({ state: 'CAPTURE_PENDING' }))).toBe(PAYMENT_POLL.movingMs);
    expect(refreshDelay(with_({ state: 'CAPTURE_PENDING', requests: ['WAITING'] }))).toBe(
      PAYMENT_POLL.waitingMs,
    );
  });

  it('H-5: 5 s while the server says the raise waits, also when the payment read moments later has its answer', () => {
    // the two reads of one refresh are two moments: the provider answered between them
    const between = data(view({ state: 'AUTHORIZED', requests: ['RESOLVED', 'RESOLVED'] }));
    if (between.kind !== 'payment') throw new Error('fixture');
    const at = (standing: (typeof HOLD_RAISES)[number]): ServicePayment => ({
      ...between,
      raise: { standing, paymentId: PAY, version: 2 },
    });
    expect(refreshDelay(at('WAITING'))).toBe(PAYMENT_POLL.waitingMs);
    for (const standing of HOLD_RAISES.filter((s) => s !== 'WAITING')) {
      expect(refreshDelay(at(standing)), standing).toBe(PAYMENT_POLL.movingMs);
    }
  });

  it('review round 2026-12-01 MAJOR-1: after an unsettled send a CREATED payment (or none yet) is read every 5 s', () => {
    expect(refreshDelay(data(view({ state: 'CREATED' })), true)).toBe(PAYMENT_POLL.waitingMs);
    expect(refreshDelay(data(null, true, false), true)).toBe(PAYMENT_POLL.waitingMs);
    // H-5 adds no timer: an AUTHORIZED payment is read every 60 s, a waiting request every 5 s
    expect(refreshDelay(data(view({ state: 'AUTHORIZED' })), true)).toBe(PAYMENT_POLL.movingMs);
    expect(refreshDelay(data(view({ state: 'AUTH_FAILED' })), true)).toBeUndefined();
    expect(refreshDelay(data(view({ state: 'CREATED' })), false)).toBeUndefined();
  });
});

describe('FIX-HO-013 D-4 (OD-W6-12 placeholder): wording only in test environments', () => {
  it('development and staging show it; production shows none', () => {
    expect(paymentWordingShown('development')).toBe(true);
    expect(paymentWordingShown('staging')).toBe(true);
    expect(paymentWordingShown('production')).toBe(false);
  });
});
