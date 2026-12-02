import { createHmac, timingSafeEqual } from 'node:crypto';

import { isDate, isUuid } from './checks.js';

/**
 * The marketing unsubscribe token (FIX-ENG-007 plan D-10, section 9; tier HIGH).
 *
 * `v1.<key id>.<payload>.<mac>`: the payload is the base64url of the canonical JSON
 * `{"p":"engagement.unsubscribe.marketing","n":<notice id>,"t":"marketing","iat":<s>,"exp":<s>}` and
 * the MAC is HMAC-SHA256 over `v1.<key id>.<payload>` under the key the id names. Nothing in it
 * names a person: no address, user id, campaign or name; the notice id is Engagement's own opaque id,
 * resolved server-side. A verifier recomputes the MAC and compares it in constant time BEFORE it
 * reads the payload, accepts only the canonical encoding (a re-encoded, padded or re-ordered token
 * is refused), and refuses another version, purpose or topic, an unknown key id and an expired
 * token. Every refusal is the same `undefined`: no caller learns why.
 *
 * The keys are a sealed runtime secret (`ENGAGEMENT_UNSUBSCRIBE_SIGNING_KEYS`): a current key and an
 * optional previous one, by id, so a key can be rotated without breaking links already sent. No key
 * and no token is ever logged, audited, evented or put in an error (`readUnsubscribeKeyring`
 * names the setting, never a value).
 */

export const UNSUBSCRIBE_TOKEN_VERSION = 'v1';
export const UNSUBSCRIBE_PURPOSE = 'engagement.unsubscribe.marketing';
export const UNSUBSCRIBE_TOPIC = 'marketing';
/** The longest token a verifier reads: an engineering bound on anonymous input, above any issued token. */
export const MAX_UNSUBSCRIBE_TOKEN_LENGTH = 512;
/** The shortest signing key, in bytes: the HMAC-SHA256 output size (RFC 2104 section 3). */
export const MIN_UNSUBSCRIBE_KEY_BYTES = 32;
/**
 * The widest lifetime a configuration may name, in seconds: an engineering bound on what a setting
 * may say (two years), not a default and not counsel's opt-out timing (OD-W9-22).
 */
export const MAX_UNSUBSCRIBE_LINK_LIFETIME_SECONDS = 63_072_000;

/**
 * The fewest distinct byte values a key may hold. 32 random bytes hold about 30; a key of one
 * repeated byte, or a few, was typed or copied, not generated. An engineering bound, never a value.
 */
export const MIN_UNSUBSCRIBE_KEY_DISTINCT_BYTES = 16;

const KEY_ID = /^[a-z0-9]{1,16}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const KEYRING = Symbol('engagement:unsubscribe-keyring');

interface SigningKey {
  readonly id: string;
  readonly secret: Buffer;
}

/** An opaque keyring: the current key signs; the current and the previous verify. */
export interface UnsubscribeKeyring {
  readonly [KEYRING]: readonly SigningKey[];
  /** The key ids, current first: safe to log; never a key. */
  readonly keyIds: readonly string[];
}

const fail = (): never => {
  throw new TypeError(
    'ENGAGEMENT_UNSUBSCRIBE_SIGNING_KEYS must be "<key id>:<base64 key>" for the current key, optionally followed by "," and the previous one: ids of 1 to 16 lower-case letters or digits, distinct, each key at least 32 random bytes',
  );
};

/**
 * Reads the sealed setting: `<key id>:<base64 key>[,<key id>:<base64 key>]`, the current key first.
 * A `TypeError` that names the setting and its shape, never a value, refuses anything else.
 */
export function readUnsubscribeKeyring(value: unknown): UnsubscribeKeyring {
  if (typeof value !== 'string' || value.length > 1024) return fail();
  const entries = value.split(',');
  if (entries.length < 1 || entries.length > 2) return fail();
  const keys: SigningKey[] = [];
  for (const entry of entries) {
    const at = entry.indexOf(':');
    const id = at < 0 ? '' : entry.slice(0, at);
    const encoded = at < 0 ? '' : entry.slice(at + 1);
    if (!KEY_ID.test(id) || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return fail();
    const secret = Buffer.from(encoded, 'base64');
    // canonical base64 only, so one key has one spelling
    if (secret.toString('base64') !== encoded || secret.length < MIN_UNSUBSCRIBE_KEY_BYTES) {
      return fail();
    }
    // a patterned key (one byte repeated, a short run copied out) is not a random key
    if (new Set(secret).size < MIN_UNSUBSCRIBE_KEY_DISTINCT_BYTES) return fail();
    if (keys.some((k) => k.id === id || k.secret.equals(secret))) return fail();
    keys.push(Object.freeze({ id, secret }));
  }
  const keyring = { keyIds: Object.freeze(keys.map((k) => k.id)) } as {
    keyIds: readonly string[];
    [KEYRING]: readonly SigningKey[];
  };
  // not enumerable: a keyring that reaches a log line, JSON or an inspector shows its ids only
  Object.defineProperty(keyring, KEYRING, { value: Object.freeze(keys), enumerable: false });
  return Object.freeze(keyring);
}

const keysOf = (keyring: UnsubscribeKeyring): readonly SigningKey[] => {
  const keys = (keyring as Partial<UnsubscribeKeyring> | null | undefined)?.[KEYRING];
  if (!Array.isArray(keys) || keys.length === 0) {
    throw new TypeError('unsubscribe token: a keyring of readUnsubscribeKeyring is required');
  }
  return keys as readonly SigningKey[];
};

const macOf = (key: SigningKey, signed: string): Buffer =>
  createHmac('sha256', key.secret).update(signed, 'utf8').digest();

const seconds = (at: Date): number => Math.floor(at.getTime() / 1000);

const payloadOf = (notificationId: string, iat: number, exp: number): string =>
  Buffer.from(
    JSON.stringify({ p: UNSUBSCRIBE_PURPOSE, n: notificationId, t: UNSUBSCRIBE_TOPIC, iat, exp }),
    'utf8',
  ).toString('base64url');

/**
 * Issues the token of one promotional notice under the current key. `lifetimeSeconds` is the
 * configured `ENGAGEMENT_UNSUBSCRIBE_LINK_LIFETIME`: there is no default, so a caller with none
 * cannot issue (D-10: the promotional email is then refused before the spend claim).
 */
export function issueUnsubscribeToken(
  keyring: UnsubscribeKeyring,
  input: {
    readonly notificationId: string;
    readonly issuedAt: Date;
    readonly lifetimeSeconds: number;
  },
): string {
  const key = keysOf(keyring)[0];
  if (key === undefined) throw new TypeError('issueUnsubscribeToken: the keyring holds no key');
  if (!isUuid(input.notificationId)) {
    throw new TypeError('issueUnsubscribeToken: notificationId must be a lowercase uuid');
  }
  if (!isDate(input.issuedAt)) {
    throw new TypeError('issueUnsubscribeToken: issuedAt must be a valid Date');
  }
  if (
    !Number.isSafeInteger(input.lifetimeSeconds) ||
    input.lifetimeSeconds < 1 ||
    input.lifetimeSeconds > MAX_UNSUBSCRIBE_LINK_LIFETIME_SECONDS
  ) {
    throw new TypeError('issueUnsubscribeToken: lifetimeSeconds is out of range');
  }
  const iat = seconds(input.issuedAt);
  const signed = `${UNSUBSCRIBE_TOKEN_VERSION}.${key.id}.${payloadOf(
    input.notificationId,
    iat,
    iat + input.lifetimeSeconds,
  )}`;
  return `${signed}.${macOf(key, signed).toString('base64url')}`;
}

export interface VerifiedUnsubscribeToken {
  readonly notificationId: string;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
}

/**
 * Verifies a token: the MAC first, in constant time, then the canonical payload, the purpose, the
 * topic and the expiry (`now` at or after `exp` is expired). `undefined` for every refusal.
 */
export function verifyUnsubscribeToken(
  keyring: UnsubscribeKeyring,
  token: unknown,
  now: Date,
): VerifiedUnsubscribeToken | undefined {
  const keys = keysOf(keyring);
  if (!isDate(now)) throw new TypeError('verifyUnsubscribeToken: now must be a valid Date');
  if (typeof token !== 'string' || token.length > MAX_UNSUBSCRIBE_TOKEN_LENGTH) return undefined;
  const parts = token.split('.');
  if (parts.length !== 4) return undefined;
  const [version, keyId, payload, mac] = parts as [string, string, string, string];
  if (version !== UNSUBSCRIBE_TOKEN_VERSION || !BASE64URL.test(payload) || !BASE64URL.test(mac)) {
    return undefined;
  }
  const key = keys.find((k) => k.id === keyId);
  if (key === undefined) return undefined;
  const expected = macOf(key, `${version}.${keyId}.${payload}`);
  const given = Buffer.from(mac, 'base64url');
  // B14: constant time, and the canonical spelling only (a re-encoded MAC is another string)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
  if (given.toString('base64url') !== mac) return undefined;
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
  if (typeof claims !== 'object' || claims === null || Array.isArray(claims)) return undefined;
  const { p, n, t, iat, exp } = claims as Record<string, unknown>;
  if (p !== UNSUBSCRIBE_PURPOSE || t !== UNSUBSCRIBE_TOPIC || !isUuid(n)) return undefined;
  if (
    typeof iat !== 'number' ||
    typeof exp !== 'number' ||
    !Number.isSafeInteger(iat) ||
    !Number.isSafeInteger(exp) ||
    iat < 0 ||
    exp <= iat
  ) {
    return undefined;
  }
  // exactly the payload an issuer writes: no extra claim, no other order or spelling
  if (payloadOf(n, iat, exp) !== payload) return undefined;
  // B15: the expiry
  if (seconds(now) >= exp) return undefined;
  return Object.freeze({
    notificationId: n,
    issuedAt: new Date(iat * 1000),
    expiresAt: new Date(exp * 1000),
  });
}
