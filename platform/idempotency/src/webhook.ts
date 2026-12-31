import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import {
  MAX_WEBHOOK_PROVIDER_LENGTH,
  WEBHOOK_DELIVERY_IN_PROGRESS,
  WEBHOOK_EVENT_ID_PATTERN,
  isWebhookNamespace,
  isWebhookProvider,
} from '@fixora/platform-webhooks';
import { isRecord } from '@fixora/shared-types';

import { WEBHOOK_RECEIPT_WINDOW } from './retention.js';
import {
  CLAIM_WEBHOOK_RECEIPT_SQL,
  LAST_WEBHOOK_RECEIPT_SQL,
  READ_WEBHOOK_RECEIPT_SQL,
  RELEASE_WEBHOOK_RECEIPT_SQL,
  TRY_WEBHOOK_LOCK_SQL,
  WEBHOOK_OPERATION_PREFIX,
} from './sql.js';

/**
 * A webhook source, `<namespace>.<provider>` as `webhookSource` of `@fixora/platform-webhooks` builds
 * it: one of its namespaces, a dot and a provider label in its grammar. The grammar is that package's,
 * so the two can never disagree.
 */
export const MAX_WEBHOOK_SOURCE_LENGTH = 'integrations.'.length + MAX_WEBHOOK_PROVIDER_LENGTH;
const FINGERPRINT = /^[0-9a-f]{64}$/;

export function isWebhookSource(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const dot = value.indexOf('.');
  return (
    dot > 0 && isWebhookNamespace(value.slice(0, dot)) && isWebhookProvider(value.slice(dot + 1))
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

async function readReceipt(
  tx: Transaction,
  operation: string,
  key: string,
  fingerprint: string,
): Promise<ReceiveOutcome<never> | undefined> {
  const existing = await tx.query<{ request_hash: string | null }>(READ_WEBHOOK_RECEIPT_SQL, [
    operation,
    key,
  ]);
  const row = existing.rows[0];
  return row === undefined
    ? undefined
    : Object.freeze({ outcome: 'duplicate', sameBody: row.request_hash === fingerprint });
}

/**
 * Applies a verified webhook delivery once per source and provider event id (FIX-API-005, decision
 * D6, amended in review). In the caller's transaction it:
 *
 * 1. reads the receipt: a committed one is a `duplicate`, answered without any lock, whatever the body
 *    (the provider's id decides; `sameBody` tells a resend from a re-signed changed body);
 * 2. otherwise tries a transaction-scoped advisory lock on the id, never waiting: not acquired means
 *    another request is applying this event now, `WEBHOOK_DELIVERY_IN_PROGRESS` (409, retryable), so
 *    a stalled handler can never make its retries wait and hold connections;
 * 3. otherwise records the receipt `completed` (a receipt committed since step 1 makes it a
 *    `duplicate`) and runs the handler in the same transaction: the receipt and the owning domain's
 *    effects commit or roll back together.
 *
 * A handler that throws has its receipt released before the error propagates, so the provider's retry
 * applies; the caller's transaction must roll back with it, as for `consumeOnce`. A receipt keeps the
 * id and the body hash, never the payload. A payment receipt expires after the `webhook-receipt-marker`
 * window (G-COM-006-2); any other keeps a null `expires_at`, because FD-14's 30 days need the sender's
 * redelivery horizon and only the payment provider's is known. Programming errors are `TypeError`s before any statement.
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
  if (typeof input.eventId !== 'string' || !WEBHOOK_EVENT_ID_PATTERN.test(input.eventId)) {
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
  const committed = await readReceipt(tx, operation, key, input.fingerprint);
  if (committed !== undefined) return committed;
  const lock = await tx.query<{ locked: boolean }>(TRY_WEBHOOK_LOCK_SQL, [`${operation}|${key}`]);
  if (lock.rows[0]?.locked !== true) throw new AppError(WEBHOOK_DELIVERY_IN_PROGRESS);
  const window = operation.startsWith(PAYMENT_RECEIPT_PREFIX) ? WEBHOOK_RECEIPT_WINDOW : null;
  const claimed = await tx.query(CLAIM_WEBHOOK_RECEIPT_SQL, [
    operation,
    key,
    input.fingerprint,
    window?.years ?? null,
    window?.days ?? null,
  ]);
  if (claimed.rowCount === 0) {
    // committed between the read and the lock: a duplicate after all, and nothing to wait for
    return (await readReceipt(tx, operation, key, input.fingerprint)) ?? DUPLICATE_UNKNOWN;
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

/** The receipts the class `webhook-receipt-marker` covers. */
const PAYMENT_RECEIPT_PREFIX = `${WEBHOOK_OPERATION_PREFIX}payments.`;

const DUPLICATE_UNKNOWN: ReceiveOutcome<never> = Object.freeze({
  outcome: 'duplicate',
  sameBody: false,
});

/**
 * What the kept receipts of a payment source say (G-PROD-006-5): the order of the last accepted report, a number of
 * `platform.event_order_seq` (`null`: none is kept), and whether one was accepted within `recentMs`. Reports that
 * were acknowledged and not applied count too. A read; it changes nothing.
 */
export async function readLastWebhookReceipt(
  tx: Transaction,
  source: string,
  recentMs: number,
): Promise<{ readonly order: number | null; readonly recent: boolean }> {
  const where = 'readLastWebhookReceipt';
  if (!isTransaction(tx)) {
    throw new TypeError(`${where}: tx must be a Transaction (an object with query)`);
  }
  if (!Number.isSafeInteger(recentMs) || recentMs < 1) {
    throw new TypeError(`${where}: recentMs must be a positive whole number`);
  }
  const operation = webhookOperation(source);
  if (!operation.startsWith(PAYMENT_RECEIPT_PREFIX)) {
    throw new TypeError(`${where}: only payment receipts are numbered`);
  }
  const result = await tx.query<{ last_no: number | null; recent: boolean }>(
    LAST_WEBHOOK_RECEIPT_SQL,
    [operation, recentMs],
  );
  const row = result.rows[0];
  return Object.freeze({ order: row?.last_no ?? null, recent: row?.recent === true });
}
