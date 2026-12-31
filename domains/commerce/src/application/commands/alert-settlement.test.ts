import { describe, expect, it } from 'vitest';

import { RECONCILIATION_KINDS } from './advance.js';
import {
  type ItemRequest,
  ONE_PERSON_KINDS,
  meaningOfItem,
  meaningOfUnmatched,
} from './alert-settlement.js';
import { UNDECIDED_PAY_KINDS } from './undecided-pay-item.js';

/**
 * Which alerts one person cannot close (FIX-COM-005 box 4): the table of
 * `docs/implementation/FIX-COM-005-alerts-plan.md`, without a database.
 */
const ITEM = 'item';
interface About {
  readonly operation?: string;
  readonly payment?: string;
  readonly payout?: string;
  /** The request is linked to this very item, and its answer came since. */
  readonly answeredSince?: boolean;
}
const meaning = (kind: string, { operation, payment, payout, answeredSince }: About) => {
  const own = {
    reconciliationItemId: answeredSince === true ? ITEM : null,
    resolution: 'APPLIED',
  };
  const about = {
    payment: { id: 'payment', provider: 'test', state: payment ?? 'CAPTURED' },
    request: operation === undefined ? undefined : { ...own, providerOperation: operation },
    release: payout === undefined ? undefined : own,
    payout: payout === undefined ? undefined : { state: payout },
  };
  const item = { id: ITEM, kind, payoutId: payout === undefined ? null : 'payout' };
  return meaningOfItem(item, about as unknown as ItemRequest);
};

describe('the alerts that need two people', () => {
  it.each([
    ['PROVIDER_ANSWER_CONFLICT', { payout: 'RELEASED' }, 'PAYOUT_SAID_OTHERWISE'],
    ['PROVIDER_FACT_REFUSED', { payout: 'RELEASED' }, 'PAYOUT_SAID_OTHERWISE'],
    ['APPLY_CONFLICT', { payout: 'FAILED' }, 'PAYOUT_SAID_OTHERWISE'],
    ['PROVIDER_OUTCOME_UNKNOWN', { payout: 'RELEASED' }, 'PAYOUT_SAID_OTHERWISE'],
    ['PROVIDER_DECLINED', { payout: 'PAID' }, 'PAYOUT_SAID_OTHERWISE'],
    ['PROVIDER_ANSWER_CONFLICT', { operation: 'refund' }, 'REFUND_SAID_OTHERWISE'],
    ['PROVIDER_FACT_REFUSED', { operation: 'refund' }, 'REFUND_SAID_OTHERWISE'],
    ['PROVIDER_ANSWER_CONFLICT', { operation: 'authorize' }, 'HOLD_SAID_OTHERWISE'],
    ['PROVIDER_ANSWER_CONFLICT', { operation: 'replaceAuthorization' }, 'HOLD_SAID_OTHERWISE'],
    ['PROVIDER_OUTCOME_UNKNOWN', { operation: 'releaseAuthorization' }, 'HOLD_SAID_OTHERWISE'],
    ['PROVIDER_CALL_MISMATCH', { operation: 'authorize' }, 'OTHER_REQUEST'],
    ['PROVIDER_CALL_MISMATCH', { operation: 'refund' }, 'OTHER_REQUEST'],
    ['PROVIDER_CALL_MISMATCH', { operation: 'capture' }, 'OTHER_REQUEST'],
    // a request for the payer's customer record: the other one may have been about money
    ['PROVIDER_CALL_MISMATCH', {}, 'OTHER_REQUEST'],
    ['PROVIDER_ANSWER_CONFLICT', { operation: 'capture' }, 'CHARGE_SAID_OTHERWISE'],
  ] as const)('%s about %j', (kind, about, expected) => {
    expect(meaning(kind, about)).toBe(expected);
  });

  /** So no ordinary case, where nothing was ever in doubt, needs a third colleague. */
  it.each([
    ['a lost answer that came since', 'PROVIDER_OUTCOME_UNKNOWN', { payout: 'RELEASED' }],
    ['a lost answer that came since', 'PROVIDER_OUTCOME_UNKNOWN', { operation: 'authorize' }],
  ] as const)('%s stays one person’s', (_name, kind, about) => {
    expect(meaning(kind, { ...about, answeredSince: true })).toBeNull();
    expect(meaning(kind, about)).not.toBeNull();
  });
  it.each([
    ['PROVIDER_DECLINED', { payout: 'FAILED' }],
    ['PROVIDER_CALL_NOT_SENT', { payout: 'HOLD' }],
    ['SWEEP_ADVANCE_FAILED', { payout: 'NOT_ELIGIBLE' }],
    ['PROVIDER_DECLINED', { operation: 'refund' }],
    ['PROVIDER_CALL_NOT_SENT', { operation: 'capture' }],
    // closing it leaves an item that says the charge is still owed, and somebody else charges
    ['PROVIDER_ANSWER_CONFLICT', { operation: 'capture', payment: 'CAPTURE_PENDING' }],
    // a raise is the same hold for another amount
    ['PROVIDER_ANSWER_CONFLICT', { operation: 'adjustAuthorization' }],
    ['DISPUTE_NOT_RECORDED', {}],
    ['PAYOUT_NOT_CREATED', {}],
  ] as const)('%s about %j is one person’s', (kind, about) => {
    expect(meaning(kind, about)).toBeNull();
  });

  /** Everything an item can be about, in every state that matters. */
  const ABOUT: readonly About[] = [
    ...['authorize', 'replaceAuthorization', 'releaseAuthorization', 'refund', 'capture'].map(
      (operation) => ({ operation }),
    ),
    ...['HOLD', 'RELEASED', 'PAID', 'FAILED'].map((payout) => ({ payout })),
    {},
  ];
  const canNeedTwo = (kind: string): boolean =>
    meaningOfUnmatched(kind) !== null || ABOUT.some((about) => meaning(kind, about) !== null);

  it('every kind of item was decided on: none is one person’s only because nobody thought of it', () => {
    const undecided = RECONCILIATION_KINDS.filter(
      (kind) => ONE_PERSON_KINDS.has(kind) === canNeedTwo(kind),
    );
    expect(undecided).toEqual([]);
  });

  it.each(UNDECIDED_PAY_KINDS)(
    '%s is one person’s, also about a payout: it waits for its reason',
    (kind) => {
      expect(ONE_PERSON_KINDS.has(kind)).toBe(true);
      expect(canNeedTwo(kind)).toBe(false);
    },
  );

  it('an item about the setup of a company’s account belongs to no payment, moves no money, and is one person’s', () => {
    expect(
      ['PROVIDER_CALL_MISMATCH', 'PROVIDER_ANSWER_CONFLICT', 'PROVIDER_OUTCOME_UNKNOWN'].map(
        meaningOfUnmatched,
      ),
    ).toEqual([null, null, null]);
  });

  it('of the reports that no payment has, money that moved; a hold and a dispute keep their own rules', () => {
    expect(
      ['UNMATCHED_CAPTURE', 'UNMATCHED_REFUND', 'UNMATCHED_PAYOUT'].map(meaningOfUnmatched),
    ).toEqual(Array(3).fill('MONEY_OF_NO_PAYMENT'));
    expect(
      ['UNMATCHED_AUTHORIZATION', 'UNMATCHED_DISPUTE', 'UNREADABLE_PROVIDER_EVENT'].map(
        meaningOfUnmatched,
      ),
    ).toEqual([null, null, null]);
  });
});
