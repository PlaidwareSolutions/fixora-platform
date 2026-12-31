import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { PAY, WO, paymentBody } from './fixtures.test-support';
import type { ServicePayment } from './load';
import {
  HOLD_RAISES,
  NEW_HOLD_REASONS,
  REFUSED_CARDS,
  type PaymentView,
  PAYMENT_STATES,
  parsePayment,
} from './read';
import {
  PAYMENT_POLL,
  NEW_HOLD_WORDS,
  NEXT_COPY,
  RAISE_COPY,
  STATUS_COPY,
  MAY_HAVE_RUN_OUT_COPY,
  RAN_OUT_BESIDE_COPY,
  RAN_OUT_COPY,
  pastStanding,
  isHoldRanOut,
  mayHoldHaveRunOut,
  copyKey,
  isAnswered,
  isToAuthorize,
  nextStep,
  noCardWhy,
  offerOf,
  paymentWordingShown,
  raiseCopyOf,
  refreshDelay,
  besideOwed,
  differenceWords,
  statusCopy,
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
  scope: { id: WO, text: 'x', price: priced && price !== undefined ? price : null },
  payment,
  raise: null,
  earlier: [],
  beside: [],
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
      [...contract, 'checking', 'chargeChecking', 'refundChecking'].sort(),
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
    // G-COM-005-24: "Nothing has been charged" is not said once something said otherwise
    expect(copyKey(view({ state: 'AUTHORIZED', holds: [18550], inDoubt: true }))).toBe(
      'chargeChecking',
    );
    expect(copyKey(view({ state: 'AUTHORIZED', holds: [18550] }))).toBe('AUTHORIZED');
  });

  it('G-COM-006-1: a hold that ended is nowhere said to be on the card', () => {
    const held = view({ state: 'AUTHORIZED', holds: [18550] });
    const ended = view({ state: 'AUTHORIZED', holds: [18550], holdEnded: true });
    expect([held.holdEnded, ended.holdEnded]).toEqual([false, true]);
    expect([isHoldRanOut(null, held), isHoldRanOut(null, ended)]).toEqual([false, true]);
    expect(isHoldRanOut(null, null)).toBe(false);
    // for work that ended, and as the next step on the page of work that goes on
    expect([pastStanding(held), pastStanding(ended)]).toEqual(['held', 'ended']);
    const next = (payment: typeof held) =>
      nextStep({ kind: 'payment', payment, raise: null, beside: [], earlier: [] } as never);
    expect([next(held), next(ended)]).toEqual([NEXT_COPY.held, NEXT_COPY.holdEnded]);
    for (const copy of [RAN_OUT_COPY, RAN_OUT_BESIDE_COPY]) {
      expect(copy.text).toContain('no longer holds');
    }
    // an earlier payment of the same work was charged: "nothing has been charged" would be untrue
    expect(RAN_OUT_BESIDE_COPY.text).not.toContain('Nothing has been charged');
  });

  it('AC-3: a decline says that no charge is recorded, offers a new card and names a person', () => {
    // not "Nothing was charged": a charge can be reported while the new card is refused (G-COM-005-24)
    expect(STATUS_COPY.AUTH_FAILED.text).toContain('Fixora has recorded no charge');
    expect(STATUS_COPY.AUTH_FAILED.text).not.toContain('Nothing was charged');
    expect(STATUS_COPY.AUTH_FAILED.support).toBe(true);
    expect(offerOf(data(view({ state: 'AUTH_FAILED' })))).toBe('retry');
  });
});

describe('G-COM-005-16: a charge that is not what the person authorized', () => {
  const charged = (
    reason: string,
    capture: number,
    owed: number,
    state = 'CAPTURED',
    more: { undecided?: boolean; otherCharged?: boolean } = {},
  ) => view({ state, capture, difference: { reason, authorized: 18550, owed, ...more } });

  it('what was authorized is the measure: above it is owed back, below it nothing more is charged', () => {
    const above = differenceWords(charged('APPROVED_PRICE', 20000, 1450));
    expect(above?.title).toBe('You were charged more than you authorized');
    expect(above?.text).toContain('is owed back to you');
    const settled = differenceWords(charged('APPROVED_PRICE', 20000, 0, 'PARTIALLY_REFUNDED'));
    expect(settled?.title).toBe('You were charged more than you authorized');
    expect(settled?.text).not.toContain('owed');
    const below = differenceWords(charged('APPROVED_PRICE', 10000, 0));
    expect(below?.text).toBe('Fixora does not charge the rest by itself.');
    // exactly what was authorized: the ordinary words say it all
    expect(differenceWords(charged('APPROVED_PRICE', 18550, 0))).toBeNull();
    expect(differenceWords(view({ state: 'CAPTURED', capture: 18550 }))).toBeNull();
  });

  it('an ended payment that was charged is owed back whole, also when the amount is the authorized one', () => {
    const owed = differenceWords(charged('OTHER_PAYMENT', 18550, 18550));
    expect(owed?.text).toContain('All of it is owed back to you');
    expect(owed?.text).toContain('Fixora does not charge your other payment');
    const settled = differenceWords(charged('OTHER_PAYMENT', 18550, 0, 'REFUNDED'));
    expect(settled?.text).toContain('All of it was given back to you');
    expect(settled?.text).not.toContain('owed');
  });

  it('a disputed charge: no refund is promised until the outcome is clear, and it is settled once the bank gave all of it back', () => {
    for (const [reason, amount, owed] of [
      ['APPROVED_PRICE', 20000, 1450],
      ['OTHER_PAYMENT', 18550, 18550],
    ] as const) {
      const words = (left: number, undecided: boolean) =>
        differenceWords(charged(reason, amount, left, 'DISPUTED', { undecided }))?.text;
      expect(words(owed, true)).toContain('Until it is clear what your bank decided');
      expect(words(owed, true)).not.toContain('as a refund to your card');
      // the bank decided for the charge: what is owed is still owed, and Fixora gives it back
      expect(words(owed, false)).toContain('as a refund to your card');
      expect(words(0, false)).toContain('was given back to you');
    }
  });

  it('the other payment was charged already: nothing says that Fixora does not charge it', () => {
    for (const undecided of [false, true]) {
      const more = { undecided, otherCharged: true };
      const text = differenceWords(charged('OTHER_PAYMENT', 18550, 18550, 'CAPTURED', more))?.text;
      expect(text).toContain('All of it is owed back to you');
      expect(text).not.toContain('your other payment');
    }
  });

  it('beside such a charge nothing says that nothing was charged, and no card is asked for until it is given back', () => {
    const beside = (payment: PaymentView, state = 'CAPTURED'): ServicePayment => {
      const now = data(payment);
      if (now.kind !== 'payment') throw new Error(now.kind);
      return { ...now, beside: [charged('OTHER_PAYMENT', 18550, 18550, state)] };
    };
    const failed = view({ state: 'AUTH_FAILED' });
    for (const state of ['CAPTURED', 'PARTIALLY_REFUNDED', 'DISPUTED']) {
      expect(besideOwed(beside(failed, state)), state).toBe(true);
      expect(offerOf(beside(failed, state)), state).toBe('none');
    }
    expect(besideOwed(beside(failed, 'REFUNDED'))).toBe(false);
    expect(offerOf(beside(failed, 'REFUNDED'))).toBe('retry');
    // given back by the bank after a dispute: the same, but only once its outcome is clear
    const disputed = (undecided: boolean): ServicePayment => {
      const now = beside(failed);
      if (now.kind !== 'payment') throw new Error(now.kind);
      return {
        ...now,
        beside: [charged('OTHER_PAYMENT', 18550, 0, 'DISPUTED', { undecided })],
      };
    };
    expect(offerOf(disputed(true))).toBe('none');
    expect(offerOf(disputed(false))).toBe('retry');
    for (const payment of [
      view({ state: 'AUTHORIZED', holds: [18550] }),
      failed,
      view({ state: 'CAPTURE_PENDING', requests: ['RESOLVED'] }),
    ]) {
      const { text } = statusCopy(payment, true);
      expect(text).toContain('An earlier payment for this work was charged');
      expect(text).not.toMatch(/Nothing has been charged|no charge of your card|try again/);
      expect(statusCopy(payment, false)).toBe(STATUS_COPY[copyKey(payment)]);
    }
    // the refund may still move, so the page keeps asking
    expect(refreshDelay(beside(failed))).toBe(60_000);
    expect(refreshDelay(beside(failed, 'REFUNDED'))).toBeUndefined();
  });

  it('while the card provider has not answered, somebody to ask is named', () => {
    expect(STATUS_COPY.AUTHORIZATION_PENDING.support).toBe(true);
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
                  hold_replacement: {
                    properties: {
                      reason: { enum: string[] };
                      method_not_accepted: { enum: string[] };
                    };
                  };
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
    expect([...REFUSED_CARDS]).toEqual(
      properties.hold_replacement.properties.method_not_accepted.enum,
    );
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
        const twoHolds =
          standing === 'CHECKING'
            ? 'your bank may show more than one hold'
            : NEW_HOLD_WORDS.twoHolds;
        expect(`${text} ${askText}`, standing).toContain(twoHolds);
        const asks = standing === 'NEEDED' || standing === 'NOT_RAISED';
        expect([ask !== undefined, otherCard !== undefined], standing).toEqual([asks, asks]);
        const ranOut = copy(standing, 'HOLD_RAN_OUT', false);
        expect(`${ranOut.text} ${ranOut.askText ?? ''}`).not.toContain('both');
      }
    });

    it('G-COM-006-1: one that may have run out: neither held, nor surely gone, and no new total', () => {
      const old = { standing: 'NEEDED', paymentId: PAY, version: 2 } as const;
      const raise = { ...old, newHold: { reason: 'HOLD_RAN_OUT', bothMayShow: true } } as const;
      const { text, ask, askText } = raiseCopyOf(raise);
      expect(text).toBe(NEW_HOLD_WORDS.needed.mayHaveRunOut);
      expect(ask).toBe('Hold the total again');
      expect(askText).toContain(NEW_HOLD_WORDS.twoHolds);
      for (const words of [text, MAY_HAVE_RUN_OUT_COPY.title, MAY_HAVE_RUN_OUT_COPY.text]) {
        expect(words).not.toMatch(/new total|has run out|no longer holds/);
      }
      const held = view({ state: 'AUTHORIZED', holds: [18550] });
      const inDoubt = view({ state: 'AUTHORIZED', holds: [18550], inDoubt: true });
      const ended = view({ state: 'AUTHORIZED', holds: [18550], holdEnded: true });
      expect([held, inDoubt, ended].map((one) => mayHoldHaveRunOut(raise, one))).toEqual([
        true,
        false,
        false,
      ]);
      const more = { ...old, newHold: { reason: 'NEW_TOTAL', bothMayShow: true } } as const;
      expect([mayHoldHaveRunOut(more, held), mayHoldHaveRunOut(null, held)]).toEqual([
        false,
        false,
      ]);
    });

    it('a hold that ran out is never called held; no outcome but the open check names a person', () => {
      for (const reason of NEW_HOLD_REASONS) {
        for (const standing of HOLD_RAISES) {
          expect(copy(standing, reason, false).text).not.toMatch(
            /still holds|earlier (amount|hold was)/,
          );
        }
      }
      expect(HOLD_RAISES.filter((k) => /person/i.test(copy(k).text))).toEqual(['CHECKING']);
      expect(copy('NOT_RAISED').text).toContain('no confirmation');
    });

    it('the card provider said no: said plainly, with another card and support, and never the refused card again', () => {
      for (const reason of NEW_HOLD_REASONS) {
        for (const [bothMayShow, card, same] of [
          [true, 'EARLIER_CARD', undefined],
          [false, 'EARLIER_CARD', undefined],
          [true, 'ENTERED_CARD', NEW_HOLD_WORDS.again],
          [true, 'BOTH_CARDS', undefined],
          [false, 'BOTH_CARDS', undefined],
        ] as const) {
          const { text, ask, askText, otherCard, support } = raiseCopyOf({
            standing: 'NOT_RAISED',
            paymentId: PAY,
            version: 2,
            newHold: { reason, bothMayShow, cardNotAccepted: card },
          });
          expect(text).toContain('did not accept');
          expect(text).toContain('charged nothing');
          expect(text).not.toMatch(/still holds|earlier hold/);
          expect(ask).toBe(same);
          expect(askText).toContain('another card');
          expect(askText?.includes(NEW_HOLD_WORDS.twoHolds)).toBe(bothMayShow);
          expect([otherCard, support]).toEqual([NEW_HOLD_WORDS.otherCard, true]);
        }
      }
    });

    it('where the hold can be raised, the words stay as they were', () => {
      for (const standing of HOLD_RAISES) {
        expect(raiseCopyOf({ standing, paymentId: PAY, version: 2 })).toBe(RAISE_COPY[standing]);
      }
    });
  });
});

describe('no card is offered where the server takes none', () => {
  const waiting = (payment: PaymentView | null): ServicePayment => {
    const shown = data(payment);
    if (shown.kind !== 'payment' || shown.scope === null) throw new Error('fixture');
    return { ...shown, scope: { ...shown.scope, changeWaits: true } };
  };
  const unheld = [null, view({ state: 'CREATED' }), view({ state: 'AUTH_FAILED' })];

  it('the work ended while its request still counts as active, or a change waits for the answer', () => {
    for (const payment of unheld) {
      const ended = data(payment, true, false);
      expect([offerOf(ended), noCardWhy(ended)]).toEqual(['none', 'work_ended']);
      expect(isToAuthorize(ended as Parameters<typeof isToAuthorize>[0])).toBe(false);
      expect(nextStep(ended)).toBeNull();
      expect(refreshDelay(ended)).toBeUndefined();
      const asked = waiting(payment);
      expect([offerOf(asked), noCardWhy(asked)]).toEqual(['none', 'change_waits']);
      // the answer can come from another device
      expect(refreshDelay(asked)).toBe(PAYMENT_POLL.movingMs);
      expect(noCardWhy(data(payment))).toBeNull();
    }
  });

  it('is not said where no card would be offered anyway', () => {
    for (const payment of [
      view({ state: 'AUTHORIZED', holds: [18550] }),
      view({ state: 'CAPTURED', holds: [18550], capture: 18550 }),
    ]) {
      expect(noCardWhy(waiting(payment))).toBeNull();
      expect(noCardWhy(data(payment, true, false))).toBeNull();
    }
    expect(noCardWhy(data(null, false, false))).toBeNull();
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
        beside: [],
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
    // G-COM-005-37: a refund that is being checked can still change
    const checked = {
      state: 'REFUNDED',
      refunds: [{ minor: 1, completed: true, inQuestion: true }],
    };
    expect(refreshDelay(with_(checked))).toBe(PAYMENT_POLL.movingMs);
    expect(refreshDelay(ended(checked))).toBe(PAYMENT_POLL.movingMs);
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

describe('the next step is always said, and only where it is true', () => {
  type Shown = Extract<ServicePayment, { readonly kind: 'payment' }>;
  const shown = (o: Parameters<typeof paymentBody>[0], more: Partial<Shown> = {}): Shown => {
    const made = data(view(o));
    if (made.kind !== 'payment') throw new Error('fixture');
    return { ...made, ...more };
  };
  const raise = (standing: (typeof HOLD_RAISES)[number]) => ({
    raise: { standing, paymentId: PAY, version: 2 },
  });
  const charged = { state: 'CAPTURED', capture: 100 } as const;
  const earlier = view({
    ...charged,
    difference: { reason: 'OTHER_PAYMENT', authorized: 100, owed: 100 },
  });

  it('a declined card: another try and the bank; never once the hold of an ended job was freed', () => {
    expect(nextStep(shown({ state: 'AUTH_FAILED' }))).toBe(NEXT_COPY.retry);
    expect(nextStep(shown({ state: 'AUTH_FAILED', release: 'RELEASED' }))).toBeNull();
    expect(STATUS_COPY.AUTH_FAILED.text).not.toMatch(/try again/i);
  });

  it('a held card: nothing to do, unless a new total or a doubt waits', () => {
    expect(nextStep(shown({ state: 'AUTHORIZED' }))).toBe(NEXT_COPY.held);
    for (const standing of HOLD_RAISES) {
      expect(nextStep(shown({ state: 'AUTHORIZED' }, raise(standing))), standing).toBeNull();
    }
    expect(nextStep(shown({ state: 'AUTHORIZED', inDoubt: true }))).toBeNull();
    expect(nextStep(shown({ state: 'AUTHORIZED', release: 'PENDING' }))).toBeNull();
    expect(nextStep(shown({ state: 'AUTHORIZED' }, { beside: [earlier] }))).toBeNull();
  });

  it('a charged card: nothing to do, only for the ordinary charge', () => {
    expect(nextStep(shown(charged))).toBe(NEXT_COPY.charged);
    const above = { reason: 'APPROVED_PRICE', authorized: 50, owed: 50 };
    expect(nextStep(shown({ ...charged, difference: above }))).toBeNull();
    expect(nextStep(shown({ ...charged, unfinished: { minor: 100 } }))).toBeNull();
  });

  it('says nothing while an answer is awaited or a person has it', () => {
    for (const state of ['CREATED', 'AUTHORIZATION_PENDING', 'CAPTURE_PENDING', 'DISPUTED']) {
      expect(nextStep(shown({ state })), state).toBeNull();
    }
    expect(nextStep(data(null))).toBeNull();
    expect(nextStep({ kind: 'none' })).toBeNull();
  });

  it('the work is "to authorize" only until its price is held', () => {
    for (const state of ['CREATED', 'AUTH_FAILED'])
      expect(isToAuthorize(shown({ state }))).toBe(true);
    expect(isToAuthorize(shown({ state: 'AUTHORIZED' }, raise('NEEDED')))).toBe(true);
    // the job ended and its hold was freed: the state reads as before the first card
    expect(isToAuthorize(shown({ state: 'CREATED', release: 'RELEASED' }))).toBe(false);
    for (const state of ['AUTHORIZED', 'CAPTURED', 'REFUNDED']) {
      expect(isToAuthorize(shown({ state })), state).toBe(false);
    }
  });

  it('"asked, nothing is confirmed yet" stands until the page shows the answer of that request', () => {
    const { version } = view({ state: 'AUTHORIZED' });
    const before = { paymentId: PAY, version: version - 1 };
    expect(isAnswered(shown({ state: 'AUTHORIZED' }), before)).toBe(true);
    expect(isAnswered(shown({ state: 'AUTH_FAILED' }), before)).toBe(true);
    // the read of before the request
    expect(isAnswered(shown({ state: 'CREATED' }), { paymentId: PAY, version })).toBe(false);
    // the failed payment that a new one follows
    expect(isAnswered(shown({ state: 'AUTH_FAILED' }), { ...before, paymentId: WO })).toBe(false);
    const waiting = { state: 'AUTHORIZATION_PENDING', requests: ['WAITING'] } as const;
    expect(isAnswered(shown(waiting), before)).toBe(false);
    expect(isAnswered(shown({ state: 'AUTHORIZED' }, raise('WAITING')), before)).toBe(false);
    expect(isAnswered(shown({ state: 'AUTHORIZED' }, { moving: true }), before)).toBe(false);
  });
});
