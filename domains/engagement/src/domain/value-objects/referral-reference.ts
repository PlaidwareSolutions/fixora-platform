/**
 * The share reference of a referral (FIX-ENG-008 plan D-2): 20 random bytes as base64url, 27
 * characters. It is a share reference, not a credential: knowing it lets a sign-up be attributed and
 * nothing else. It names no person and is never derived from one.
 */
export const REFERRAL_REFERENCE_BYTES = 20;
export const REFERRAL_REFERENCE_PATTERN = /^[A-Za-z0-9_-]{27}$/;

export function isReferralReference(value: unknown): value is string {
  return typeof value === 'string' && REFERRAL_REFERENCE_PATTERN.test(value);
}

/** Encodes the random bytes a caller drew (the command draws them; this stays pure). */
export function referralReferenceOf(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array) || bytes.length !== REFERRAL_REFERENCE_BYTES) {
    throw new TypeError(`referralReferenceOf: ${String(REFERRAL_REFERENCE_BYTES)} bytes required`);
  }
  return Buffer.from(bytes).toString('base64url');
}
