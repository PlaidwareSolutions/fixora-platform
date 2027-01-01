import type { StaffPaymentResponse, StaffPayoutResponse } from '@fixora/api-client';

/** Real-shaped payment records for the unit tests (FIX-OPSW-008). Fixture ids and amounts only. */
export const PAYMENT_ID = '0c1d2e3f-4a5b-4c6d-8e7f-000000800101';
export const PAYOUT_ID = '0c1d2e3f-4a5b-4c6d-8e7f-000000800201';
export const OPERATION_ID = '0c1d2e3f-4a5b-4c6d-8e7f-000000800301';
export const ITEM_ID = '0c1d2e3f-4a5b-4c6d-8e7f-000000800401';
export const COMPANY_ID = '0c1d2e3f-4a5b-4c6d-8e7f-000000800501';
export const PERSON_ID = '0c1d2e3f-4a5b-4c6d-8e7f-000000800601';
export const READ_ID = '0c1d2e3f-4a5b-4c6d-8e7f-000000800701';
const other = (n: number): string => `0c1d2e3f-4a5b-4c6d-8e7f-0000008009${String(n)}`;
const AT = '2026-12-20T10:00:00.000Z';

export const usd = (cents: number) => ({ amount_minor: cents, currency: 'USD' });

export function payment(overrides: Partial<StaffPaymentResponse> = {}): StaffPaymentResponse {
  return {
    id: PAYMENT_ID,
    work_order_id: other(10),
    state: 'AUTHORIZED',
    version: 3,
    currency: 'USD',
    state_changed_at: AT,
    created_at: '2026-12-20T09:00:00.000Z',
    authorizations: [
      {
        id: other(11),
        sequence_number: 1,
        scope_version_id: other(12),
        amount: usd(30000),
        authorized_at: AT,
      },
    ],
    capture: null,
    refunds: [],
    requests: [],
    payer_user_id: other(13),
    payee_organization_id: COMPANY_ID,
    fee_splits: [],
    hold_release: null,
    hold_release_request: null,
    replaced_hold_releases: [],
    unfinished_work_charge: null,
    charge_difference: null,
    charge_in_doubt: false,
    dispute_return: null,
    dispute_left_aside: null,
    recorded_charge: false,
    kept_hold_decisions: [],
    reported_charge: null,
    intents: [],
    reconciliation_items: [],
    disputes: [],
    dispute_check: null,
    payouts: [],
    payouts_truncated: false,
    ...overrides,
  };
}

export const REFUND_ID = '0c1d2e3f-4a5b-4c6d-8e7f-000000800801';
export type Refund = StaffPaymentResponse['refunds'][number];
export const refund = (overrides: Partial<Refund> = {}): Refund => ({
  id: REFUND_ID,
  payment_id: PAYMENT_ID,
  amount: usd(5000),
  status: 'REQUESTED',
  requested_at: '2026-12-20T11:00:00.000Z',
  completed_at: null,
  ...overrides,
});

export type Intent = StaffPaymentResponse['intents'][number];
export const intent = (overrides: Partial<Intent> = {}): Intent => ({
  operation_id: OPERATION_ID,
  command: 'CapturePayment',
  amount: usd(30000),
  asked_by_user_id: PERSON_ID,
  asked_at: '2026-12-20T11:00:00.000Z',
  resolution: null,
  resolved_at: null,
  reconciliation_item_id: null,
  refund_id: null,
  provider_answer: { status: 'UNKNOWN', amount: null, needs_confirmation: false },
  provider_read: null,
  not_taken: null,
  not_taken_at: null,
  not_taken_by_user_id: null,
  refund_shown: null,
  ...overrides,
});

export type Item = StaffPaymentResponse['reconciliation_items'][number];
export const item = (overrides: Partial<Item> = {}): Item => ({
  about: 'PAYMENT',
  about_dispute: true,
  id: ITEM_ID,
  kind: 'DISPUTE_OPENED',
  status: 'OPEN',
  difference: usd(0),
  detected_at: '2026-12-20T12:00:00.000Z',
  resolved_by_user_id: null,
  resolved_at: null,
  version: 1,
  ...overrides,
});

export function payout(overrides: Partial<StaffPayoutResponse> = {}): StaffPayoutResponse {
  return {
    id: PAYOUT_ID,
    payment_id: PAYMENT_ID,
    payment_capture_id: other(14),
    payee_organization_id: COMPANY_ID,
    payee_share: usd(27000),
    processing_fee: usd(900),
    amount: usd(26100),
    state: 'HOLD',
    version: 3,
    state_changed_at: AT,
    created_at: AT,
    release_requests: [],
    way_out: null,
    way_out_refused: null,
    stuck_step: null,
    unmatched_dispute_open: false,
    set_up_by_user_ids: [],
    ...overrides,
  };
}

export type Release = StaffPayoutResponse['release_requests'][number];
export const release = (overrides: Partial<Release> = {}): Release => ({
  operation_id: OPERATION_ID,
  asked_by_user_id: PERSON_ID,
  asked_at: '2026-12-20T13:00:00.000Z',
  resolution: null,
  resolved_at: null,
  reconciliation_item_id: null,
  provider_read: null,
  outcome_step: null,
  outcome: null,
  provider_answer: { status: 'NOT_ASKED', amount: null, needs_confirmation: false },
  ...overrides,
});
