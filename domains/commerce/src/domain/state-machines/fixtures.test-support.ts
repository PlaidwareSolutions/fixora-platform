import { type Money, money } from '@fixora/money';

import type {
  Dispute,
  Payment,
  PaymentAuthorization,
  PaymentCapture,
  Payout,
  Refund,
} from '../aggregates/model.js';
import type {
  DisputeStatus,
  PaymentState,
  PayoutState,
  RefundStatus,
} from '../value-objects/vocabulary.js';
import type { ApprovedPrice, CommerceActor, ProviderFact } from './common.js';
import type { PayoutEligibilityFacts, PayoutReleaseRule } from './payout-operations.js';

/** Fixtures of the FIX-COM-003 rule tests (test-only). Fixed ids and instants; nothing random. */

export const PAYMENT_ID = '00000000-0000-4000-8000-000000000001';
export const OTHER_PAYMENT_ID = '00000000-0000-4000-8000-000000000002';
export const WORK_ORDER_ID = '00000000-0000-4000-8000-000000000010';
export const PAYER_ID = '00000000-0000-4000-8000-000000000040';
export const STAFF_ID = '00000000-0000-4000-8000-000000000041';
export const PAYEE_ID = '00000000-0000-4000-8000-000000000050';
export const V1 = '00000000-0000-4000-8000-000000000101';
export const V2 = '00000000-0000-4000-8000-000000000102';
export const V3 = '00000000-0000-4000-8000-000000000103';
export const AUTH_1 = '00000000-0000-4000-8000-000000000201';
export const AUTH_2 = '00000000-0000-4000-8000-000000000202';
export const CAPTURE_ID = '00000000-0000-4000-8000-000000000301';
export const REFUND_1 = '00000000-0000-4000-8000-000000000401';
export const REFUND_2 = '00000000-0000-4000-8000-000000000402';
export const DISPUTE_ID = '00000000-0000-4000-8000-000000000501';
export const PAYOUT_ID = '00000000-0000-4000-8000-000000000601';
export const SHARE_ID = '00000000-0000-4000-8000-000000000602';
export const FEE_ID = '00000000-0000-4000-8000-000000000603';
export const EVENT_ID = '00000000-0000-4000-8000-000000000701';
export const ITEM_ID = '00000000-0000-4000-8000-000000000702';

export const T0 = new Date('2026-11-24T10:00:00.000Z');
export const T1 = new Date('2026-11-24T11:00:00.000Z');
export const T2 = new Date('2026-11-25T11:00:00.000Z');

export const usd = (minor: bigint): Money => money(minor, 'USD');

export const PAYER: CommerceActor = Object.freeze({ kind: 'PERSON', userId: PAYER_ID });
export const STAFF: CommerceActor = Object.freeze({ kind: 'PERSON', userId: STAFF_ID });
export const JOB: CommerceActor = Object.freeze({ kind: 'JOB', job: 'ReleaseEligiblePayouts' });

export const PRICE_1: ApprovedPrice = Object.freeze({ scopeVersionId: V1, amount: usd(10_000n) });
export const PRICE_2: ApprovedPrice = Object.freeze({ scopeVersionId: V2, amount: usd(12_500n) });

export const payment = (state: PaymentState, overrides: Partial<Payment> = {}): Payment =>
  Object.freeze({
    id: PAYMENT_ID,
    workOrderId: WORK_ORDER_ID,
    payerUserId: PAYER_ID,
    payeeOrganizationId: PAYEE_ID,
    provider: 'test-provider',
    providerPaymentReference: null,
    currency: 'USD' as Payment['currency'],
    state,
    stateChangedAt: T0,
    version: 4,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  });

export const authorization = (
  sequenceNumber: number,
  price: ApprovedPrice = PRICE_1,
  id = sequenceNumber === 1 ? AUTH_1 : AUTH_2,
): PaymentAuthorization =>
  Object.freeze({
    id,
    paymentId: PAYMENT_ID,
    sequenceNumber,
    scopeVersionId: price.scopeVersionId,
    amount: price.amount,
    providerReference: null,
    authorizedAt: T0,
    createdAt: T0,
  });

export const capture = (amount: Money = PRICE_1.amount): PaymentCapture =>
  Object.freeze({
    id: CAPTURE_ID,
    paymentId: PAYMENT_ID,
    amount,
    providerReference: null,
    capturedAt: T0,
    createdAt: T0,
  });

export const refund = (amount: Money, status: RefundStatus = 'REQUESTED', id = REFUND_1): Refund =>
  Object.freeze({
    id,
    paymentId: PAYMENT_ID,
    amount,
    status,
    providerReference: null,
    requestedAt: T0,
    completedAt: status === 'COMPLETED' ? T0 : null,
    createdAt: T0,
    updatedAt: T0,
  });

export const dispute = (status: DisputeStatus = 'OPENED', amount: Money = usd(5_000n)): Dispute =>
  Object.freeze({
    id: DISPUTE_ID,
    paymentId: PAYMENT_ID,
    amount,
    provider: 'test-provider',
    providerReference: 'dp_TEST_1',
    status,
    openedAt: T0,
    resolvedAt: status === 'RESOLVED' ? T0 : null,
    createdAt: T0,
    updatedAt: T0,
  });

export const payout = (state: PayoutState, overrides: Partial<Payout> = {}): Payout =>
  Object.freeze({
    id: PAYOUT_ID,
    payeeAmountId: SHARE_ID,
    processingFeeId: FEE_ID,
    paymentId: PAYMENT_ID,
    paymentCaptureId: CAPTURE_ID,
    payeeOrganizationId: PAYEE_ID,
    payeeShare: usd(9_000n),
    processingFee: usd(300n),
    amount: usd(8_700n),
    provider: 'test-provider',
    providerPayoutReference: null,
    state,
    stateChangedAt: T0,
    version: 2,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  });

/** A provider-backed fact (decision D-5). */
export const confirmed = (overrides: Record<string, unknown> = {}): ProviderFact =>
  Object.freeze({
    outcome: 'CONFIRMED',
    source: Object.freeze({ kind: 'PROVIDER_EVENT', providerEventId: EVENT_ID }),
    occurredAt: T1,
    ...overrides,
  });
export const declined = (overrides: Record<string, unknown> = {}): ProviderFact =>
  confirmed({ outcome: 'DECLINED', ...overrides });
export const UNKNOWN: ProviderFact = Object.freeze({ outcome: 'UNKNOWN' });

/** A test release rule (Development tests only; no rule exists in any environment, OD-W6-07). */
export const RULE: PayoutReleaseRule = Object.freeze({
  policyName: 'commerce.test-payout-release',
  policyVersion: 1,
  requireCustomerSignoff: true,
  reviewPeriodSeconds: 3600,
});

/** Every eligibility input known and favourable, `now` after the review period. */
export const favourable = (): PayoutEligibilityFacts =>
  Object.freeze({
    paymentRecords: Object.freeze({
      payment: payment('CAPTURED'),
      refunds: Object.freeze([]),
      disputes: Object.freeze([]),
    }),
    workCompletion: Object.freeze({ completedAt: T0 }),
    customerSignoff: Object.freeze({ signedOffAt: T1 }),
    claimOpen: false,
    riskHold: false,
    payeeActive: true,
  });
export const NOW = T2;

/** Fixora's clock when a fact is applied (D-26): after every fixture instant. */
export const APPLIED_AT = new Date('2026-11-24T12:00:00.000Z');

/** The applied result of a provider-path operation; fails the test on `ALREADY_APPLIED` (m-2). */
export function applied<T extends { readonly outcome: string }>(
  result: T,
): Exclude<T, { readonly outcome: 'ALREADY_APPLIED' }> {
  if (result.outcome === 'ALREADY_APPLIED') throw new Error('expected the fact to be applied');
  return result as Exclude<T, { readonly outcome: 'ALREADY_APPLIED' }>;
}
