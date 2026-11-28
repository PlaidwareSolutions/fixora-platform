import { timingSafeEqual } from 'node:crypto';

import { SecretValue } from '@fixora/platform-config';

import { INTEGRATION_SECRET_ROTATION_OVERLAP_MS, MIN_SECRET_BYTES } from './settings.js';

/**
 * The secrets of one purpose of one integration (FIX-ECO-006 plan D-10, D-11): the outbound signing
 * secrets of an endpoint, or the inbound verification secrets of a partner. One secret normally; two
 * during a rotation, each with the instant it became active (FIX-ECO-001's `registered_at`). With two,
 * both sign and verify until the newer one has been active for `INTEGRATION_SECRET_ROTATION_OVERLAP_MS`;
 * after that only the newer one does, without a deploy. Three or more are refused.
 *
 * The secret values stay `SecretValue`s; the keyring reveals one only to the signing primitive.
 */
export interface KeyringEntry {
  readonly secret: SecretValue;
  readonly activeFrom: Date;
}

/** Every keyring this module built, with its secrets newest first (never reachable from outside). */
const KEYRINGS = new WeakMap<object, readonly SecretValue[]>();

export interface SecretKeyring {
  /** The secrets valid at `now`, newest first. Never empty for an instant at or after the newest `activeFrom`. */
  validAt(now: Date): readonly SecretValue[];
}

function bytesOf(secret: SecretValue): Buffer {
  return Buffer.from(secret.reveal(), 'utf8');
}

/** Builds a keyring; a malformed entry is a `TypeError` that never repeats a secret. */
export function createKeyring(entries: readonly KeyringEntry[]): SecretKeyring {
  const list: unknown = entries;
  if (!Array.isArray(list) || list.length < 1 || list.length > 2) {
    throw new TypeError('a keyring holds one secret, or two during a rotation overlap');
  }
  for (const entry of entries as unknown[]) {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      !((entry as KeyringEntry).secret instanceof SecretValue) ||
      typeof (entry as KeyringEntry).secret.reveal() !== 'string' ||
      !((entry as KeyringEntry).activeFrom instanceof Date) ||
      Number.isNaN((entry as KeyringEntry).activeFrom.getTime())
    ) {
      throw new TypeError('a keyring entry is { secret: SecretValue<string>, activeFrom: Date }');
    }
    if (bytesOf((entry as KeyringEntry).secret).length < MIN_SECRET_BYTES) {
      throw new TypeError(
        `an integration secret must be at least ${String(MIN_SECRET_BYTES)} bytes`,
      );
    }
  }
  const sorted = [...entries].sort((a, b) => b.activeFrom.getTime() - a.activeFrom.getTime());
  const [newest, older] = sorted;
  if (newest === undefined) throw new TypeError('a keyring holds at least one secret');
  if (older !== undefined && secretsEqual(newest.secret, older.secret)) {
    throw new TypeError('the two secrets of a rotation must differ');
  }
  const keyring: SecretKeyring = Object.freeze({
    validAt(now: Date): readonly SecretValue[] {
      const at = now.getTime();
      if (older === undefined) return Object.freeze([newest.secret]);
      // before the newer secret is active only the older one is valid
      if (at < newest.activeFrom.getTime()) return Object.freeze([older.secret]);
      if (at < newest.activeFrom.getTime() + INTEGRATION_SECRET_ROTATION_OVERLAP_MS) {
        return Object.freeze([newest.secret, older.secret]);
      }
      return Object.freeze([newest.secret]);
    },
  });
  KEYRINGS.set(
    keyring,
    sorted.map((entry) => entry.secret),
  );
  return keyring;
}

export function isSecretKeyring(value: unknown): value is SecretKeyring {
  return typeof value === 'object' && value !== null && KEYRINGS.has(value);
}

function secretsEqual(a: SecretValue, b: SecretValue): boolean {
  const left = bytesOf(a);
  const right = bytesOf(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Separate secrets each way (D-10): refuses a composition whose inbound verification keyring and
 * outbound signing keyring share any secret value. The answer never says which.
 */
export function assertDistinctKeyrings(inbound: SecretKeyring, outbound: SecretKeyring): void {
  if (!isSecretKeyring(inbound) || !isSecretKeyring(outbound)) {
    throw new TypeError('assertDistinctKeyrings: both arguments must be keyrings');
  }
  const all = (keyring: SecretKeyring): readonly SecretValue[] => KEYRINGS.get(keyring) ?? [];
  for (const a of all(inbound)) {
    for (const b of all(outbound)) {
      if (secretsEqual(a, b)) {
        throw new TypeError('the inbound and outbound secrets of an integration must differ');
      }
    }
  }
}
