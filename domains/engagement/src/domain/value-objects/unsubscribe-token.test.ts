import { createHash, createHmac } from 'node:crypto';
import { inspect } from 'node:util';

import { describe, expect, test } from 'vitest';

import {
  MAX_UNSUBSCRIBE_LINK_LIFETIME_SECONDS,
  issueUnsubscribeToken,
  readUnsubscribeKeyring,
  verifyUnsubscribeToken,
} from './unsubscribe-token.js';

/**
 * FIX-ENG-007 plan D-10 and section 9 (tier HIGH): sign, verify, tamper, purpose, topic, expiry and
 * key rotation. Break by hand B14 (the MAC check) and B15 (the expiry) fail here.
 */

// test-only keys, generated for this file; never a deployment's
const secretOf = (label: string) => createHash('sha256').update(`test key ${label}`).digest();
const SECRET_A = secretOf('a');
const KEY_A = SECRET_A.toString('base64');
const KEY_B = Buffer.concat([secretOf('b'), secretOf('b2').subarray(0, 16)]).toString('base64');
const KEY_C = secretOf('c').toString('base64');
const ring = readUnsubscribeKeyring(`a1:${KEY_A}`);
const NOTICE = '0b1f6a52-3c1e-4d7a-9b61-5f2e8c9d0a11';
const ISSUED = new Date('2026-12-08T09:00:00Z');
const LIFETIME = 3600;
const during = new Date('2026-12-08T09:30:00Z');

const issue = (keyring = ring, notificationId = NOTICE) =>
  issueUnsubscribeToken(keyring, { notificationId, issuedAt: ISSUED, lifetimeSeconds: LIFETIME });

/** A token an attacker who HAD the key could mint: only for the payload rules behind the MAC. */
function forge(claims: unknown, keyId = 'a1', secret = SECRET_A, raw?: string) {
  const payload = Buffer.from(raw ?? JSON.stringify(claims), 'utf8').toString('base64url');
  const signed = `v1.${keyId}.${payload}`;
  return `${signed}.${createHmac('sha256', secret).update(signed).digest('base64url')}`;
}
const iat = Math.floor(ISSUED.getTime() / 1000);
const CLAIMS = Object.freeze({
  p: 'engagement.unsubscribe.marketing',
  n: NOTICE,
  t: 'marketing',
  iat,
  exp: iat + LIFETIME,
});

describe('the unsubscribe token', () => {
  test('a token issued under the current key verifies and names only the notice and its instants', () => {
    const token = issue();
    expect(token).toMatch(/^v1\.a1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    expect(verifyUnsubscribeToken(ring, token, during)).toEqual({
      notificationId: NOTICE,
      issuedAt: ISSUED,
      expiresAt: new Date(ISSUED.getTime() + LIFETIME * 1000),
    });
    // the canonical payload: the forge helper and the issuer agree byte for byte
    expect(forge(CLAIMS)).toBe(token);
    const payload = JSON.parse(
      Buffer.from(token.split('.')[2] ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    expect(Object.keys(payload)).toEqual(['p', 'n', 't', 'iat', 'exp']);
  });

  test('B14: a forged, tampered, truncated or re-encoded token is refused', () => {
    const token = issue();
    const [v, k, payload, mac] = token.split('.') as [string, string, string, string];
    const other = issue(ring, '7d0c2b1a-5e4f-4a3b-8c2d-1e0f9a8b7c6d').split('.')[2] ?? '';
    const flipped = `${mac.slice(0, -1)}${mac.endsWith('A') ? 'B' : 'A'}`;
    for (const bad of [
      `${v}.${k}.${other}.${mac}`, // another notice under this MAC
      `${v}.${k}.${payload}.${flipped}`,
      `${v}.${k}.${payload}.${mac.slice(0, 20)}`,
      `${v}.${k}.${payload}.`,
      `${v}.${k}.${payload}`,
      `${v}.${k}.${payload}.${mac}=`, // padded
      `${v}.${k}.${payload}.${mac}.x`,
      `${v}.${k}.${payload}.${Buffer.from(mac, 'base64url').toString('base64')}`, // re-encoded
      `${v}.${k}.${payload}.${Buffer.alloc(32).toString('base64url')}`,
      ` ${token}`,
      `${token}\n`,
      token.toUpperCase(),
      '',
      'v1...',
      'x'.repeat(513),
      undefined,
      null,
      42,
      { token },
      [token],
    ]) {
      expect(verifyUnsubscribeToken(ring, bad, during)).toBeUndefined();
    }
    // a MAC whose last character carries other unused bits decodes to the same bytes: refused
    const last = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const twin = last[last.indexOf(mac.at(-1) ?? '') ^ 1] ?? '';
    const respelled = `${v}.${k}.${payload}.${mac.slice(0, -1)}${twin}`;
    if (
      Buffer.from(respelled.split('.')[3] ?? '', 'base64url').equals(Buffer.from(mac, 'base64url'))
    ) {
      expect(verifyUnsubscribeToken(ring, respelled, during)).toBeUndefined();
    }
  });

  test('another version, purpose or topic is refused even under a valid MAC', () => {
    expect(verifyUnsubscribeToken(ring, forge(CLAIMS), during)).toBeDefined();
    for (const claims of [
      { ...CLAIMS, p: 'engagement.unsubscribe.all' },
      { ...CLAIMS, p: 'identity.email-verification' },
      { ...CLAIMS, t: 'work_order_updates' },
      { ...CLAIMS, n: 'not-a-uuid' },
      { ...CLAIMS, n: NOTICE.toUpperCase() },
      { ...CLAIMS, iat: String(iat) },
      { ...CLAIMS, exp: iat },
      { ...CLAIMS, exp: iat + 0.5 },
      { ...CLAIMS, iat: -1 },
      { ...CLAIMS, u: '7d0c2b1a-5e4f-4a3b-8c2d-1e0f9a8b7c6d' }, // an extra claim
      { n: NOTICE, p: CLAIMS.p, t: CLAIMS.t, iat, exp: iat + LIFETIME }, // another order
      [CLAIMS],
      'marketing',
      null,
    ]) {
      expect(verifyUnsubscribeToken(ring, forge(claims), during)).toBeUndefined();
    }
    expect(
      verifyUnsubscribeToken(ring, forge(null, 'a1', undefined, '{not json'), during),
    ).toBeUndefined();
    expect(
      verifyUnsubscribeToken(
        ring,
        forge(null, 'a1', undefined, ` ${JSON.stringify(CLAIMS)}`),
        during,
      ),
    ).toBeUndefined();
    const v2 = forge(CLAIMS).replace(/^v1/, 'v2');
    expect(verifyUnsubscribeToken(ring, v2, during)).toBeUndefined();
  });

  test('B15: valid until the expiry instant, refused from it on', () => {
    const token = issue();
    const end = ISSUED.getTime() + LIFETIME * 1000;
    expect(verifyUnsubscribeToken(ring, token, new Date(end - 1000))).toBeDefined();
    expect(verifyUnsubscribeToken(ring, token, new Date(end))).toBeUndefined();
    expect(verifyUnsubscribeToken(ring, token, new Date(end + 86_400_000))).toBeUndefined();
  });

  test('key rotation: the previous key still verifies, the current one signs, an unknown id is refused', () => {
    const old = issue();
    const rotated = readUnsubscribeKeyring(`b2:${KEY_B},a1:${KEY_A}`);
    expect(rotated.keyIds).toEqual(['b2', 'a1']);
    expect(verifyUnsubscribeToken(rotated, old, during)?.notificationId).toBe(NOTICE);
    const fresh = issue(rotated);
    expect(fresh.startsWith('v1.b2.')).toBe(true);
    expect(verifyUnsubscribeToken(rotated, fresh, during)).toBeDefined();
    // the old ring does not know the new key; a retired key no longer verifies
    expect(verifyUnsubscribeToken(ring, fresh, during)).toBeUndefined();
    const retired = readUnsubscribeKeyring(`b2:${KEY_B},c3:${KEY_C}`);
    expect(verifyUnsubscribeToken(retired, old, during)).toBeUndefined();
    // the right payload under a key id that names another key
    expect(verifyUnsubscribeToken(rotated, forge(CLAIMS, 'b2', SECRET_A), during)).toBeUndefined();
  });

  test('issuing needs a notice id, an instant and a configured lifetime: there is no default', () => {
    const base = { notificationId: NOTICE, issuedAt: ISSUED, lifetimeSeconds: LIFETIME };
    for (const input of [
      { ...base, notificationId: 'x' },
      { ...base, issuedAt: new Date('nonsense') },
      { ...base, lifetimeSeconds: 0 },
      { ...base, lifetimeSeconds: 1.5 },
      { ...base, lifetimeSeconds: MAX_UNSUBSCRIBE_LINK_LIFETIME_SECONDS + 1 },
      { ...base, lifetimeSeconds: undefined as unknown as number },
    ]) {
      expect(() => issueUnsubscribeToken(ring, input)).toThrow(TypeError);
    }
    expect(() => issueUnsubscribeToken({} as never, base)).toThrow(TypeError);
    expect(() => verifyUnsubscribeToken({ keyIds: ['a1'] } as never, issue(), during)).toThrow(
      TypeError,
    );
  });

  test('the sealed setting: its shape is enforced and a refusal never repeats a value', () => {
    for (const bad of [
      undefined,
      '',
      KEY_A,
      `A1:${KEY_A}`,
      `a1:${SECRET_A.subarray(0, 31).toString('base64')}`,
      // long enough, but patterned: one repeated byte, and fifteen distinct values
      `a1:${Buffer.alloc(32, 0xa1).toString('base64')}`,
      `a1:${Buffer.from(Array.from({ length: 45 }, (_, i) => i % 15)).toString('base64')}`,
      `a1:${KEY_A},a1:${KEY_B}`,
      `a1:${KEY_A},b2:${KEY_A}`,
      `a1:${KEY_A},b2:${KEY_B},c3:${KEY_C}`,
      `a1:${KEY_A.replace(/=+$/, '')}`,
      `a1:not base64`,
      `a1:${KEY_A},`,
    ]) {
      let message = '';
      try {
        readUnsubscribeKeyring(bad);
      } catch (error) {
        expect(error).toBeInstanceOf(TypeError);
        message = (error as Error).message;
      }
      expect(message).toContain('ENGAGEMENT_UNSUBSCRIBE_SIGNING_KEYS');
      expect(message).not.toContain(KEY_A);
      expect(message).not.toContain(KEY_B.slice(0, 12));
    }
  });

  test('B20: a keyring shows its key ids only, however it is printed', () => {
    const rotated = readUnsubscribeKeyring(`b2:${KEY_B},a1:${KEY_A}`);
    const hexA = SECRET_A.toString('hex');
    for (const printed of [
      JSON.stringify(rotated),
      inspect(rotated, { depth: 10, showHidden: false }),
      String(Object.entries(rotated)),
      JSON.stringify({ ...rotated }),
    ]) {
      expect(printed).not.toContain(KEY_A);
      expect(printed).not.toContain(KEY_B);
      expect(printed).not.toContain(hexA);
      expect(printed).not.toContain('a1a1a1');
    }
    expect(JSON.stringify(rotated)).toBe('{"keyIds":["b2","a1"]}');
  });
});
