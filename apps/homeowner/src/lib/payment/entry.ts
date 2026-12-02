import type { ClientSettings } from '../settings';

/**
 * The provider's card entry, as a client port (FIX-HO-013 D-6; FIX-COM-006 plan D-3; outline G-13).
 * The card is entered only on the provider's own page or fields; this app receives back ONE thing,
 * the provider's opaque payment-method reference, which it keeps in memory for the one send of the
 * authorization and never stores, logs or reports. No Fixora code reads, holds or logs a card
 * number or security code: this lane has no card field at all (`source-scan.test.ts`).
 *
 * Kinds today:
 * - `fixture` (development only, as the sign-in fixture): no card field; "Use the test payment
 *   method" hands back an opaque test reference, standing in for the provider's fields against the
 *   scripted provider of the test suites.
 * - `unavailable` (staging and production): card entry is not offered; the page names the contact.
 *
 * Hand-off H-2 (OD-W6-17, owner 2026-12-01: Stripe Connect): a `provider` kind mounts the provider's
 * fields with the entry Commerce returns (G-COM-002-1, H-1) or sends the person to its hosted page,
 * whose return lands on this page as a refetch only (`provider-return.ts`).
 */
export type PaymentEntryKind = 'fixture' | 'unavailable';

export function entryKindFor(appEnv: ClientSettings['appEnv']): PaymentEntryKind {
  return appEnv === 'development' ? 'fixture' : 'unavailable';
}

/** What the entry hands back. Only `method` carries anything, and that is an opaque reference. */
export type EntryResult =
  { readonly kind: 'method'; readonly reference: string } | { readonly kind: 'cancelled' };

/** The contract's shape of a payment-method reference (`AuthorizePaymentRequest`). */
const REFERENCE = /^[\x21-\x7e]{1,255}$/;

/** Whether a value is a reference the authorization may carry (an opaque token, never digits alone). */
export function isMethodReference(value: string): boolean {
  return REFERENCE.test(value) && !/^[0-9 -]+$/.test(value);
}

/** The development fixture's reference: opaque, random, never shaped like a card number. */
export function fixtureReference(newId: () => string = () => crypto.randomUUID()): string {
  return `fixture-method-${newId()}`;
}
