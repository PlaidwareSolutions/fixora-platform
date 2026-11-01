import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

type Bytes = Uint8Array | string;

function toBuffer(value: Bytes): Buffer {
  return typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value);
}

/**
 * Compares a computed signature with a presented one in constant time (FIX-API-005, decision D5). A
 * length difference is still compared against a buffer of the expected length, so the time taken does
 * not reveal how much of a guess matched; it then answers `false`. An empty expected value never
 * matches, so a verifier that computed nothing cannot accept anything.
 */
export function signaturesEqual(expected: Bytes, presented: Bytes): boolean {
  const left = toBuffer(expected);
  const right = toBuffer(presented);
  if (left.length === 0) return false;
  if (left.length !== right.length) {
    timingSafeEqual(left, left);
    return false;
  }
  return timingSafeEqual(left, right);
}

/** HMAC-SHA256 of `data` under `secret`, the primitive most provider schemes build on. */
export function hmacSha256(secret: Bytes, data: Bytes): Buffer {
  if (toBuffer(secret).length === 0) throw new TypeError('hmacSha256: secret must not be empty');
  return createHmac('sha256', toBuffer(secret)).update(toBuffer(data)).digest();
}

/** The SHA-256 of a delivery's raw body in lower-case hex: its fingerprint in the receipt marker. */
export function bodyFingerprint(rawBody: Uint8Array): string {
  return createHash('sha256').update(rawBody).digest('hex');
}
