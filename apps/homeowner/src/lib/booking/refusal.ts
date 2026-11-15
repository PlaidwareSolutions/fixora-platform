import type { ApiFailure } from '@fixora/api-client';

/**
 * A refusal of the create, by stable code and never by message (FIX-HO-008 D6). Every refusal
 * creates nothing. `alternative` says which way out the screen offers; the wording is the view's.
 */
export type RefusalKind =
  'windows' | 'trade' | 'urgency' | 'unavailable' | 'precondition' | 'other';

export interface Refusal {
  readonly kind: RefusalKind;
  readonly alternative: 'choose_again' | 'waitlist' | 'retry' | 'none';
}

const BY_CODE: Readonly<Record<string, Refusal>> = Object.freeze({
  FULFILLMENT_WINDOWS_INVALID: { kind: 'windows', alternative: 'choose_again' },
  FULFILLMENT_TRADE_NOT_BOOKABLE: { kind: 'trade', alternative: 'none' },
  FULFILLMENT_URGENCY_NOT_SUPPORTED: { kind: 'urgency', alternative: 'none' },
  FULFILLMENT_BOOKING_POLICY_UNAVAILABLE: { kind: 'unavailable', alternative: 'retry' },
  FULFILLMENT_POLICY_UNAVAILABLE: { kind: 'unavailable', alternative: 'retry' },
  FULFILLMENT_PRECONDITION_NOT_MET: { kind: 'precondition', alternative: 'waitlist' },
});

/** The booking-specific refusal for a failure, or `undefined` when the shared states apply. */
export function refusalOf(failure: ApiFailure): Refusal | undefined {
  if (failure.kind !== 'api') return undefined;
  return Object.hasOwn(BY_CODE, failure.code) ? BY_CODE[failure.code] : undefined;
}
