import { type ApiFailure, type CommandOutcome, mayBeCarriedOut } from '@fixora/api-client';

import type { IntentBook } from '../onboarding-property/intent-book';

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
  // FIX-FUL-006 review M1: the region's zone source failed; nothing was created, a retry may pass
  FULFILLMENT_PORT_UNAVAILABLE: { kind: 'unavailable', alternative: 'retry' },
  // an aggregate-state check, not a geographic one: neutral copy, the waitlist only as a conditional option
  FULFILLMENT_PRECONDITION_NOT_MET: { kind: 'precondition', alternative: 'waitlist' },
});

/** The booking-specific refusal for a failure, or `undefined` when the shared states apply. */
export function refusalOf(failure: ApiFailure): Refusal | undefined {
  if (failure.kind !== 'api') return undefined;
  return Object.hasOwn(BY_CODE, failure.code) ? BY_CODE[failure.code] : undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The person's own open requests for this problem, when the server refused a booking because of them:
 * nothing was made. Empty for every other failure, and for an answer that names none.
 */
export function openRequestIdsOf(failure: ApiFailure): readonly string[] {
  if (failure.kind !== 'api' || failure.code !== 'FULFILLMENT_OPEN_REQUEST_EXISTS') return [];
  const { open_request_ids: ids } = failure.details;
  if (!Array.isArray(ids)) return [];
  return ids.filter((id): id is string => typeof id === 'string' && UUID.test(id));
}

/**
 * A definitive refusal: the server read the request and said no (a 4xx other than timeout, early
 * and rate-limit statuses). It resolves the intent, so a changed or repeated attempt after it is a
 * new submission with a new key (TECH-003 semantics).
 */
export function isDefinitiveRefusal(failure: ApiFailure): boolean {
  return (
    failure.kind === 'api' &&
    failure.status >= 400 &&
    failure.status < 500 &&
    ![408, 425, 429].includes(failure.status)
  );
}

/**
 * Record one attempt: a success or a definitive refusal drops the key of its step, any other failure
 * keeps it. A refusal is definitive only when no try with that key may have been carried out: after a
 * lost answer, or while the same send is still running, the key is all that ties the next press to it.
 */
export function settleIntent(
  book: IntentBook,
  step: string,
  signature: string,
  outcome: CommandOutcome<unknown>,
): void {
  if (!outcome.ok && isDefinitiveRefusal(outcome.failure) && !mayBeCarriedOut(outcome)) {
    book.forget(step);
    return;
  }
  book.record(step, signature, outcome);
}
