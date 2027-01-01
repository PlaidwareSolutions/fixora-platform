import { money } from '@fixora/money';
import { expect, test } from 'vitest';

import type { Refund } from '../../domain/aggregates/model.js';
import { recordedForOthers } from './refund-record.js';

const AT = new Date('2026-12-30T10:00:00.000Z');
const refund = (id: string, more: Partial<Refund>): Refund => ({
  id,
  paymentId: 'p',
  amount: money(5_000n, 'USD'),
  confirmedAmount: null,
  status: 'COMPLETED',
  providerReference: `re_${id}`,
  requestedAt: AT,
  completedAt: AT,
  failedAt: null,
  replacesRefundId: null,
  createdAt: AT,
  updatedAt: AT,
  ...more,
});

test('the names of other refunds: those recorded as paid, and one whose record was taken back for good', () => {
  const failed = { status: 'FAILED', completedAt: null, failedAt: AT } as const;
  const refunds = [
    refund('own', {}),
    refund('paid', {}),
    refund('failed', failed),
    refund('taken', { ...failed, isFound: true, isTakenOut: true }),
    refund('unnamed', { providerReference: null }),
  ];
  expect(recordedForOthers(refunds, 'own')).toEqual(['re_paid', 're_taken']);
});
