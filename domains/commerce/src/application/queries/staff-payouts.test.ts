import { randomUUID } from 'node:crypto';

import { money } from '@fixora/money';
import { expect, test } from 'vitest';

import { type StaffPaymentRuntime, PAYMENT_PAYOUT_LIMIT } from './facts.js';
import { getPaymentAsStaff } from './queries.js';

/** FIX-OPSW-008: the database allows one payout per payee share, so the bound is proven on a stub. */
const AT = new Date('2026-12-24T10:00:00.000Z');
const none = () => Promise.resolve([]);

function runtimeWith(count: number, asked: number[]): StaffPaymentRuntime {
  const payment = {
    id: randomUUID(),
    workOrderId: randomUUID(),
    state: 'CAPTURED',
    version: 1,
    currency: 'USD',
    stateChangedAt: AT,
    createdAt: AT,
    payerUserId: randomUUID(),
    payeeOrganizationId: randomUUID(),
  };
  return {
    database: { transaction: (work: (tx: unknown) => unknown) => work({}) },
    payments: {
      loadPayment: () => Promise.resolve(payment),
      listAuthorizations: none,
      listCaptures: none,
      listRefunds: none,
      listFeeSplits: none,
      listDisputes: none,
    },
    providerEvents: {
      listDisputeReports: none,
      latestDisputeCheck: () => Promise.resolve(null),
      listRefundChecks: () => Promise.resolve([]),
      latestUnplacedRefundReport: () => Promise.resolve(null),
      latestPlatformFee: () => Promise.resolve(undefined),
      hasUnplacedRefundReport: () => Promise.resolve(false),
      listFoundRefunds: () => Promise.resolve([]),
      listFailedFoundLooks: () => Promise.resolve([]),
      listFoundRefundRecords: () => Promise.resolve([]),
    },
    intents: { listIntentsForPayment: none },
    keptHolds: {
      listDecisions: none,
      recordedChargeJob: () => Promise.resolve(null),
      chargedDecision: () => Promise.resolve(null),
    },
    reconciliation: {
      listReconciliationItemsForPayment: none,
      listItemSubjectsForPayment: () => Promise.resolve(new Map()),
      hasOpenItemAboutHolds: () => Promise.resolve(false),
    },
    payoutRecords: {
      listPayoutsOfPayment: (_tx: unknown, _id: string, limit: number) => {
        asked.push(limit);
        return Promise.resolve(
          Array.from({ length: Math.min(count, limit) }, () => ({
            id: randomUUID(),
            state: 'HOLD',
            version: 3,
            amount: money(8_700n, 'USD'),
            stateChangedAt: AT,
            providerPayoutReference: 'po_needle',
          })),
        );
      },
    },
  } as unknown as StaffPaymentRuntime;
}

test.each([
  [PAYMENT_PAYOUT_LIMIT, false],
  [PAYMENT_PAYOUT_LIMIT + 5, true],
])('%i payouts: at most 50 are listed, truncated: %s', async (count, truncated) => {
  const asked: number[] = [];
  const view = await getPaymentAsStaff(runtimeWith(count, asked), randomUUID());
  expect(asked).toEqual([51]);
  expect(view.payouts).toHaveLength(50);
  expect(view.payouts_truncated).toBe(truncated);
  expect(Object.keys(view.payouts[0] ?? {})).toEqual([
    'id',
    'state',
    'version',
    'amount',
    'state_changed_at',
  ]);
  expect(JSON.stringify(view)).not.toContain('needle');
});
