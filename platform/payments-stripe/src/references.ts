import {
  MUTATING_OPERATIONS,
  type MutatingOperation,
  NAMED_REQUEST_UNCLEAR,
} from '@fixora/platform-payments';

/**
 * References and keys (ADR-0021 SC-3 item 2, SC-4).
 *
 * Under direct charges every object of a payment lives on the payee's connected account, so the
 * adapter answers composite references `acct_<id>/<object id>`: opaque to Fixora (the port's
 * `ProviderReference`, 1 to 255 visible ASCII characters), and enough for the adapter to address the
 * object again without any new port field. A webhook names the same composite (`event.account` plus
 * the object id), so an answer and a webhook about one object carry one reference (PC-9).
 */

/** A connected account id. */
const ACCOUNT = /^acct_[A-Za-z0-9]{1,64}$/;
/** An object id of one of the given prefixes. */
const OBJECT = /^([a-z]{2,8})_[A-Za-z0-9]{1,180}$/;

export interface CompositeReference {
  readonly account: string;
  readonly objectId: string;
  readonly kind: string;
}

export function isAccountId(value: unknown): value is string {
  return typeof value === 'string' && ACCOUNT.test(value);
}

/** `acct_…/<prefix>_…` from its parts; a part of the wrong shape is a `TypeError` (a defect). */
export function composite(account: string, objectId: string): string {
  if (!ACCOUNT.test(account) || !OBJECT.test(objectId)) {
    throw new TypeError('composite: an account id and an object id are required');
  }
  return `${account}/${objectId}`;
}

/**
 * Reads a composite reference whose object id has one of `kinds` as its prefix (`pi`, `ch`, `re`,
 * `cus`, `seti`, `po`, `dp`); anything else is `null`, which the caller refuses before any send.
 */
export function parseComposite(
  value: unknown,
  kinds: readonly string[],
): CompositeReference | null {
  if (typeof value !== 'string') return null;
  const slash = value.indexOf('/');
  if (slash < 0 || value.includes('/', slash + 1)) return null;
  const account = value.slice(0, slash);
  const objectId = value.slice(slash + 1);
  const match = OBJECT.exec(objectId);
  if (!ACCOUNT.test(account) || match === null) return null;
  const kind = match[1] ?? '';
  return kinds.includes(kind) ? Object.freeze({ account, objectId, kind }) : null;
}

/** A plain object id of one of `kinds`, or `null`. */
export function parseObjectId(value: unknown, kinds: readonly string[]): string | null {
  if (typeof value !== 'string') return null;
  const match = OBJECT.exec(value);
  return match !== null && kinds.includes(match[1] ?? '') ? value : null;
}

/** The prefix every Fixora idempotency key starts with (SC-4). */
export const IDEMPOTENCY_KEY_PREFIX = 'fixora.v1.';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * ADR-0021 SC-4, ADR-0019 PC-1: `fixora.v1.<operation>.<operationId>`, one key per intended effect.
 * The operation name lets the verifier tell an authorization from a raise on the same PaymentIntent
 * without a database read; the operation id is the call record's lower-case uuid. Never anything
 * else: no correlation id, no person.
 */
export function idempotencyKey(operation: MutatingOperation, operationId: string): string {
  if (!(MUTATING_OPERATIONS as readonly string[]).includes(operation) || !UUID.test(operationId)) {
    throw new TypeError('idempotencyKey: a mutating operation and a lower-case uuid are required');
  }
  return `${IDEMPOTENCY_KEY_PREFIX}${operation}.${operationId}`;
}

export interface EchoedKey {
  readonly operation: MutatingOperation;
  readonly operationId: string;
}

/**
 * The operation an event's echoed idempotency key names (SC-5 "Echo"), or `null` when the event
 * carries no key, a key of the Dashboard or another client, or one this version did not write. A
 * key that starts with Fixora's prefix but does not parse is `undefined`: malformed, never ignored.
 */
export function parseEchoedKey(value: unknown): EchoedKey | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return undefined;
  if (!value.startsWith(IDEMPOTENCY_KEY_PREFIX)) return null;
  const rest = value.slice(IDEMPOTENCY_KEY_PREFIX.length);
  const dot = rest.lastIndexOf('.');
  if (dot < 0) return undefined;
  const operation = rest.slice(0, dot);
  const operationId = rest.slice(dot + 1);
  if (!(MUTATING_OPERATIONS as readonly string[]).includes(operation) || !UUID.test(operationId)) {
    return undefined;
  }
  return Object.freeze({ operation: operation as MutatingOperation, operationId });
}

/**
 * What an event's payout says about Fixora's request, from its own metadata (SC-5, amendment
 * 2026-12-25): the operation id, `UNCLEAR` for anything that is not one, `null` when it says nothing.
 * Metadata can be edited at the provider, so it is weaker than the echoed key.
 */
export function namedRequestOf(object: Readonly<Record<string, unknown>>): string | null {
  const metadata = object.metadata;
  if (metadata === null || metadata === undefined) return null;
  if (typeof metadata !== 'object') return NAMED_REQUEST_UNCLEAR;
  const value = (metadata as Record<string, unknown>)[OPERATION_METADATA_KEY];
  if (value === undefined || value === null) return null;
  return typeof value === 'string' && UUID.test(value) ? value : NAMED_REQUEST_UNCLEAR;
}

/** The metadata key every created object carries (SC-4): Fixora's operation id, nothing else. */
export const OPERATION_METADATA_KEY = 'fixora_operation_id';
