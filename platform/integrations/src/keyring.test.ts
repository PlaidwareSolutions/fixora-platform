import { SecretValue } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { assertDistinctKeyrings, createKeyring, isSecretKeyring } from './keyring.js';
import {
  INTEGRATION_SECRET_ROTATION_OVERLAP_MS,
  OUTBOUND_DELIVERY_SETTINGS,
  retryHorizonMs,
} from './settings.js';

/** FIX-ECO-006 plan D-10, D-11: one or two secrets per purpose, distinct each way, the named overlap. */
const A = 'eco006-keyring-a-0123456789abcdef01234567';
const B = 'eco006-keyring-b-0123456789abcdef01234567';
const C = 'eco006-keyring-c-0123456789abcdef01234567';
const T0 = new Date('2026-11-01T00:00:00Z');
const T1 = new Date('2026-11-10T00:00:00Z');
const entry = (value: string, activeFrom = T0) => ({ secret: new SecretValue(value), activeFrom });
const messageOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (error) {
    return (error as Error).message;
  }
  return '';
};

describe('createKeyring', () => {
  test('holds one secret, or two during a rotation; none or three are refused', () => {
    expect(isSecretKeyring(createKeyring([entry(A)]))).toBe(true);
    expect(isSecretKeyring(createKeyring([entry(A), entry(B, T1)]))).toBe(true);
    expect(() => createKeyring([])).toThrow(TypeError);
    expect(() => createKeyring([entry(A), entry(B, T1), entry(C, T1)])).toThrow(TypeError);
    expect(isSecretKeyring({ validAt: () => [] })).toBe(false);
  });

  test('a short secret or two equal secrets are refused, and the message never repeats a value', () => {
    expect(messageOf(() => createKeyring([entry('short-secret')]))).toMatch(/at least 32 bytes/);
    expect(messageOf(() => createKeyring([entry('short-secret')]))).not.toMatch(/short-secret/);
    const same = messageOf(() => createKeyring([entry(A), entry(A, T1)]));
    expect(same).toMatch(/must differ/);
    expect(same).not.toContain(A);
    expect(() => createKeyring([{ secret: A, activeFrom: T0 } as never])).toThrow(TypeError);
  });

  test('both secrets are valid from the newer one becoming active until the overlap has passed', () => {
    const keyring = createKeyring([entry(A), entry(B, T1)]);
    const reveal = (at: Date) => keyring.validAt(at).map((s) => s.reveal());
    expect(reveal(new Date(T1.getTime() - 1))).toEqual([A]);
    expect(reveal(T1)).toEqual([B, A]);
    expect(reveal(new Date(T1.getTime() + INTEGRATION_SECRET_ROTATION_OVERLAP_MS - 1))).toEqual([
      B,
      A,
    ]);
    expect(reveal(new Date(T1.getTime() + INTEGRATION_SECRET_ROTATION_OVERLAP_MS))).toEqual([B]);
  });

  test('the overlap is longer than the retry horizon of one delivery (plan D-11)', () => {
    expect(INTEGRATION_SECRET_ROTATION_OVERLAP_MS).toBe(7 * 24 * 3_600_000);
    expect(INTEGRATION_SECRET_ROTATION_OVERLAP_MS).toBeGreaterThan(
      retryHorizonMs(OUTBOUND_DELIVERY_SETTINGS),
    );
  });
});

describe('assertDistinctKeyrings (separate secrets each way)', () => {
  test('refuses an inbound and an outbound keyring that share a secret, without naming it', () => {
    const inbound = createKeyring([entry(A), entry(B, T1)]);
    expect(() => {
      assertDistinctKeyrings(inbound, createKeyring([entry(C)]));
    }).not.toThrow();
    const shared = messageOf(() => {
      assertDistinctKeyrings(inbound, createKeyring([entry(B)]));
    });
    expect(shared).toMatch(/must differ/);
    expect(shared).not.toContain(B);
    expect(() => {
      assertDistinctKeyrings(inbound, { validAt: () => [] });
    }).toThrow(TypeError);
  });
});
