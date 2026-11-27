/**
 * The contact address (FIX-ID-008 plan decisions D-1, D-2 and D-4): a person's own address on one
 * delivery channel, with its verification state. Founder round 19 (OD-W7-03 option B) chose email
 * only: no phone number, SMS or push token exists here. A new or changed address is `UNVERIFIED`;
 * only `VerifyContactAddress` makes it `VERIFIED`, and only for the address that was proven.
 *
 * The address is personal data: it is returned to its owner, to the privacy export and to
 * Engagement's delivery actors through `GetDeliveryAddress`, and never written to a log, an audit
 * row, an event or an error.
 */

/** The channels an address may be held for (OD-W7-03 option B). */
export const CONTACT_CHANNELS: readonly string[] = Object.freeze(['email']);

export const CONTACT_ADDRESS_STATES = Object.freeze(['UNVERIFIED', 'VERIFIED'] as const);
export type ContactAddressState = (typeof CONTACT_ADDRESS_STATES)[number];

export interface ContactAddress {
  readonly id: string;
  readonly userId: string;
  readonly channel: string;
  readonly address: string;
  readonly state: ContactAddressState;
  readonly verifiedAt: Date | null;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** The database's bound (`contact_addresses_address_check`). */
export const MAX_CONTACT_ADDRESS_LENGTH = 254;
const MAX_LOCAL_PART_LENGTH = 64;
const WHITESPACE_OR_CONTROL = /[\s\p{Cc}]/u;

export const isContactChannel = (value: unknown): value is string =>
  typeof value === 'string' && CONTACT_CHANNELS.includes(value);

export const isContactAddressState = (value: unknown): value is ContactAddressState =>
  typeof value === 'string' && (CONTACT_ADDRESS_STATES as readonly string[]).includes(value);

/**
 * D-2: a bounded syntactic check, not a deliverability proof (the verifier proves the address): 3 to
 * 254 characters, no whitespace or control character, exactly one `@` with 1 to 64 characters before
 * it and a domain after it holding a dot that neither begins nor ends it. No normalisation: the
 * address is kept as sent.
 */
export function isEmailAddress(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length < 3 || value.length > MAX_CONTACT_ADDRESS_LENGTH) return false;
  if (WHITESPACE_OR_CONTROL.test(value)) return false;
  const parts = value.split('@');
  if (parts.length !== 2) return false;
  const [local, domain] = parts as [string, string];
  if (local.length < 1 || local.length > MAX_LOCAL_PART_LENGTH) return false;
  if (!domain.includes('.') || domain.startsWith('.') || domain.endsWith('.')) return false;
  return !domain.includes('..');
}
