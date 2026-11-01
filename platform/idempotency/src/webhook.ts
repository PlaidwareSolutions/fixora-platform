import type { Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import {
  CLAIM_WEBHOOK_RECEIPT_SQL,
  READ_WEBHOOK_RECEIPT_SQL,
  RELEASE_WEBHOOK_RECEIPT_SQL,
  WEBHOOK_OPERATION_PREFIX,
} from './sql.js';

/**
 * A webhook source, `<namespace>.<provider>`: a lower-case namespace, a dot and a lower-case path
 * label (`payments.acme-pay`); at most 100 characters. `webhookSource` of `@fixora/platform-webhooks`
 * builds it.
 */
export const WEBHOOK_SOURCE_PATTERN = /^[a-z][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/;
export const MAX_WEBHOOK_SOURCE_LENGTH = 100;
/** The provider's own event id: 1 to 255 visible ASCII characters. */
const EVENT_ID = /^[\x21-\x7e]{1,255}$/;
const FINGERPRINT = /^[0-9a-f]{64}$/;

export function isWebhookSource(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_WEBHOOK_SOURCE_LENGTH &&
    WEBHOOK_SOURCE_PATTERN.test(value)
  );
}

/** The `operation` a source's receipt markers are stored under. */
export function webhookOperation(source: string): string {
  if (!isWebhookSource(source)) {
    throw new TypeError('webhookOperation: source must be namespace.provider in lower case');
  }
  return `${WEBHOOK_OPERATION_PREFIX}${source}`;
}

export interface ReceiveOnceInput {
  /** `<namespace>.<provider>`; each source is its own namespace of event ids. */
  readonly source: string;
  /** The provider's own event id, which deduplication keys on. */
  readonly eventId: string;
  /** The SHA-256 of the delivery's raw body in lower-case hex, kept for diagnosis. */
  readonly fingerprint: string;
}

export type ReceiveOutcome<T> =
  | { readonly outcome: 'applied'; readonly result: T }
  | {
      readonly outcome: 'duplicate';
      /** Whether the earlier delivery's body had the same fingerprint; a provider may re-sign a resend. */
      readonly sameBody: boolean;
    };

function isTransaction(value: unknown): value is Transaction {
  return isRecord(value) && typeof value.query === 'function';
}

/**
 * Applies a verified webhook delivery once per source and provider event id (FIX-API-005, decision
 * D6). In the caller's transaction it records the receipt; on a first delivery the handler runs in
 * the same transaction and its result is `applied`, so the marker and the handler's effects (the
 * owning domain's record and its outbox events) commit or roll back together. A delivery whose id is
 * already recorded runs nothing and is a `duplicate`, whatever its body: the provider's id decides,
 * and `sameBody` tells a resend from a changed body. A handler that throws has its marker released
 * before the error propagates, so the provider's retry applies. A concurrent delivery of the same id
 * waits for the first transaction and then finds the marker, or proceeds if it rolled back. The
 * marker keeps the id and the body hash, never the payload; `expires_at` stays null (retention is
 * the owner's open question, FIX-API-005 section 1.6). Programming errors are `TypeError`s before any
 * statement.
 */
export async function receiveOnce<T>(
  tx: Transaction,
  input: ReceiveOnceInput,
  handle: (tx: Transaction) => Promise<T>,
): Promise<ReceiveOutcome<T>> {
  if (!isTransaction(tx)) {
    throw new TypeError('receiveOnce: tx must be a Transaction (an object with query)');
  }
  if (!isRecord(input) || !isWebhookSource(input.source)) {
    throw new TypeError('receiveOnce: input.source must be namespace.provider in lower case');
  }
  if (typeof input.eventId !== 'string' || !EVENT_ID.test(input.eventId)) {
    throw new TypeError('receiveOnce: input.eventId must be 1 to 255 visible ASCII characters');
  }
  if (typeof input.fingerprint !== 'string' || !FINGERPRINT.test(input.fingerprint)) {
    throw new TypeError('receiveOnce: input.fingerprint must be a lower-case SHA-256 hex digest');
  }
  if (typeof handle !== 'function') {
    throw new TypeError('receiveOnce: handle must be a function of the transaction');
  }
  const operation = webhookOperation(input.source);
  const key = input.eventId;
  const claimed = await tx.query(CLAIM_WEBHOOK_RECEIPT_SQL, [operation, key, input.fingerprint]);
  if (claimed.rowCount === 0) {
    const existing = await tx.query<{ request_hash: string | null }>(READ_WEBHOOK_RECEIPT_SQL, [
      operation,
      key,
    ]);
    return Object.freeze({
      outcome: 'duplicate',
      sameBody: existing.rows[0]?.request_hash === input.fingerprint,
    });
  }
  if (claimed.rowCount !== 1) {
    throw new Error(
      `receiveOnce: the receipt insert affected ${String(claimed.rowCount)} rows, not 0 or 1`,
    );
  }
  let result: T;
  try {
    result = await handle(tx);
  } catch (error) {
    // As consumeOnce: a caller that swallows the error and commits stores no false receipt.
    await tx.query(RELEASE_WEBHOOK_RECEIPT_SQL, [operation, key]).catch(() => undefined);
    throw error;
  }
  return Object.freeze({ outcome: 'applied', result });
}
