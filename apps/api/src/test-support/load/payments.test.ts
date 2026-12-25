import { randomUUID } from 'node:crypto';

import { money } from '@fixora/money';
import { describe, expect, test } from 'vitest';

import { type AskedMoney, type JobMoney, type ReportRecord, moneyProblems } from './payments.js';
import {
  type BookEntry,
  CARD_FEE_MINOR,
  PAYEE_ACCOUNT,
  type ProviderReport,
  createProviderBook,
} from './provider-book.js';

/**
 * The money check of a load run is only worth something if it fails (plan D-9): a clean run has no
 * problem, and each broken record or book entry below names its own.
 */
const ASKED: AskedMoney = {
  currency: 'USD',
  jobs: 2,
  firstPrice: 100n,
  approvedPrice: 1_000n,
  platformFee: 100n,
  refund: 50n,
  refundedJobs: 1,
};
const entry = (
  kind: BookEntry['kind'],
  amountMinor: bigint,
  reference: string,
  on: string,
  platformFeeMinor?: bigint,
): BookEntry => ({
  operationId: `${kind}-${reference}`,
  kind,
  amountMinor,
  currency: 'USD',
  reference,
  on,
  ...(platformFeeMinor === undefined ? {} : { platformFeeMinor }),
  calls: 1,
});
const charged = (reference: string): BookEntry[] => [
  entry('authorize', 100n, reference, 'customer'),
  entry('adjustAuthorization', 1_000n, reference, reference),
  entry('capture', 1_000n, reference, reference, 100n),
];
const SHARE = 900n;
const PAID = SHARE - CARD_FEE_MINOR;
const BOOK: readonly BookEntry[] = [
  ...charged('paid'),
  entry('createPayout', PAID, 'payout', PAYEE_ACCOUNT),
  ...charged('returned'),
  entry('refund', 50n, 'refund', 'returned'),
];
const PAYOUT = { state: 'PAID', amount: PAID, share: SHARE, fee: CARD_FEE_MINOR, requests: 1 };
const PAID_JOB: JobMoney = {
  state: 'CAPTURED',
  currency: 'USD',
  holds: [100n, 1_000n],
  captures: [1_000n],
  refunds: [],
  payouts: [PAYOUT],
  platform_fee: 100n,
  reference: 'paid',
};
const RETURNED_JOB: JobMoney = {
  ...PAID_JOB,
  state: 'PARTIALLY_REFUNDED',
  refunds: [{ status: 'COMPLETED', amount: 50n }],
  payouts: [{ ...PAYOUT, state: 'NOT_ELIGIBLE', requests: 0 }],
  reference: 'returned',
};
const REPORTS: ReportRecord = {
  made: 9,
  recorded: 9,
  not_applied: 0,
  open_items: 0,
  unanswered_calls: 0,
};

interface Run {
  readonly asked?: AskedMoney;
  readonly jobs?: readonly JobMoney[];
  readonly book?: readonly BookEntry[];
  readonly reports?: ReportRecord;
}
const check = (run: Run) =>
  moneyProblems(
    run.asked ?? ASKED,
    run.jobs ?? [PAID_JOB, RETURNED_JOB],
    run.book ?? BOOK,
    run.reports ?? REPORTS,
  );
const paid = (change: Partial<JobMoney>): Run => ({
  jobs: [{ ...PAID_JOB, ...change }, RETURNED_JOB],
});
const returned = (change: Partial<JobMoney>): Run => ({
  jobs: [PAID_JOB, { ...RETURNED_JOB, ...change }],
});
const changed = (operationId: string, change: Partial<BookEntry>): Run => ({
  book: BOOK.map((one) => (one.operationId === operationId ? { ...one, ...change } : one)),
});

describe('FIX-PROD-003 Part 1b: the money check of a load run', () => {
  test('a run in which every rule holds has no problem', () => {
    expect(check({})).toEqual([]);
  });

  test.each<[string, Run, string]>([
    ['a second payment', { jobs: [PAID_JOB, RETURNED_JOB, PAID_JOB] }, 'one payment per job'],
    [
      'a second hold',
      { book: [...BOOK, entry('authorize', 100n, 'again', 'customer')] },
      'one hold per job',
    ],
    ['a request sent twice', changed('capture-paid', { calls: 2 }), 'more than once'],
    [
      'a raise to another amount',
      changed('adjustAuthorization-paid', { amountMinor: 1_001n }),
      'a hold at the provider',
    ],
    ['a hold recorded twice', paid({ holds: [100n, 1_000n, 1_000n] }), 'a recorded hold'],
    [
      'a second charge at the provider',
      {
        book: [
          ...BOOK,
          { ...entry('capture', 1_000n, 'paid', 'paid', 100n), operationId: 'other' },
        ],
      },
      'did not charge the approved price once',
    ],
    ['a second recorded charge', paid({ captures: [1_000n, 1_000n] }), 'one recorded charge'],
    ['a second payout record', paid({ payouts: [PAYOUT, PAYOUT] }), 'one payout record'],
    [
      'a payout of one cent more',
      paid({ payouts: [{ ...PAYOUT, amount: PAID + 1n }] }),
      'do not add up',
    ],
    [
      'another platform fee at the provider',
      changed('capture-paid', { platformFeeMinor: 99n }),
      'do not add up',
    ],
    [
      'a refund of another amount',
      returned({ refunds: [{ status: 'COMPLETED', amount: 51n }] }),
      'a refund is not',
    ],
    [
      'a refund paid twice at the provider',
      { book: [...BOOK, entry('refund', 50n, 'refund-2', 'returned')] },
      'a refund is not',
    ],
    ['a refunded job paid out', returned({ payouts: [PAYOUT] }), 'a refunded job was paid out'],
    [
      'a payout asked twice',
      paid({ payouts: [{ ...PAYOUT, requests: 2 }] }),
      'not paid out exactly once',
    ],
    [
      'a payout never paid',
      paid({ payouts: [{ ...PAYOUT, state: 'RELEASED' }] }),
      'not paid out exactly once',
    ],
    ['a refund too few', { asked: { ...ASKED, refundedJobs: 2 } }, 'the asked jobs were refunded'],
    [
      'a second payout at the provider',
      { book: [...BOOK, entry('createPayout', PAID, 'payout-2', PAYEE_ACCOUNT)] },
      'paid out other amounts',
    ],
    [
      'a payout to another company',
      changed('createPayout-payout', { on: 'acct_someone_else' }),
      'another company',
    ],
    [
      'a charge on a hold of no job',
      { book: [...BOOK, entry('capture', 1_000n, 'unknown', 'unknown', 100n)] },
      'something else than the jobs asked',
    ],
    [
      'a refund on a charge of no job',
      { book: [...BOOK, entry('refund', 50n, 'refund-3', 'unknown')] },
      'something else than the jobs asked',
    ],
    ['a payment in another currency', paid({ currency: 'EUR' }), 'another currency'],
    [
      'a charge in another currency',
      changed('capture-paid', { currency: 'EUR' }),
      'another currency',
    ],
    ['a lost report', { reports: { ...REPORTS, recorded: 8 } }, 'recorded exactly once'],
    ['a report not applied', { reports: { ...REPORTS, not_applied: 1 } }, 'was not applied'],
    ['an open item', { reports: { ...REPORTS, open_items: 1 } }, 'open for a person'],
    ['a call with no answer', { reports: { ...REPORTS, unanswered_calls: 1 } }, 'no final answer'],
  ])('%s is found', (_name, run, sentence) => {
    expect(check(run)).toContainEqual(expect.stringContaining(sentence));
  });
});

describe('FIX-PROD-003 Part 1b: the stand-in provider', () => {
  const hold = (operationId: string, minor: bigint) => ({
    operationId,
    amount: money(minor, 'USD'),
    customerReference: 'cus_1',
    paymentMethodReference: 'pm_1',
  });

  test('moves the money once for one operation id, reports it once, and refuses another amount', async () => {
    const sent: ProviderReport[] = [];
    const book = createProviderBook((report) => sent.push(report));
    const { gateway } = book.providers;
    const operationId = randomUUID();
    const first = await gateway.authorize(hold(operationId, 500n), {} as never);
    const again = await gateway.authorize(hold(operationId, 500n), {} as never);
    expect(again).toEqual(first);
    expect(book.entries()).toMatchObject([{ kind: 'authorize', amountMinor: 500n, calls: 2 }]);
    expect(book.reports()).toHaveLength(1);
    expect(sent).toEqual(book.reports());
    await expect(
      (async () => gateway.authorize(hold(operationId, 501n) as never, {} as never))(),
    ).rejects.toThrow(/one operation id for two different requests/);
  });
});
