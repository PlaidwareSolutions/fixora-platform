import { createHash } from 'node:crypto';

import type { JsonValue, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  IDEMPOTENCY_KEY_INVALID,
  IDEMPOTENCY_KEY_REQUIRED,
  IDEMPOTENCY_KEY_REUSED,
  IDEMPOTENCY_REQUEST_IN_PROGRESS,
} from './http-errors.js';
import { HTTP_RECORD_WINDOW } from './retention.js';
import {
  CLAIM_HTTP_RECORD_SQL,
  COMPLETE_HTTP_RECORD_SQL,
  FORGET_HTTP_RECORDS_OF_SQL,
  RELEASE_HTTP_RECORD_SQL,
  HTTP_OPERATION_PREFIX,
  READ_HTTP_RECORD_SQL,
  TRY_KEY_LOCK_SQL,
} from './sql.js';

/** The header a client sends (API & Contract Specification section 4), in Node's lower-case form. */
export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';

/**
 * The key grammar (FIX-API-003, decision D3): 8 to 128 characters of letters, digits, `.`, `_`, `:`
 * and `-`, starting with a letter or digit. A uuid fits.
 */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

export function isIdempotencyKey(value: unknown): value is string {
  return typeof value === 'string' && IDEMPOTENCY_KEY_PATTERN.test(value);
}

/**
 * Reads the header value of an idempotent operation: absent or blank is `IDEMPOTENCY_KEY_REQUIRED`,
 * outside the grammar is `IDEMPOTENCY_KEY_INVALID`. The value is never echoed.
 */
export function requireIdempotencyKey(header: string | undefined): string {
  if (header === undefined || header.trim() === '') throw new AppError(IDEMPOTENCY_KEY_REQUIRED);
  if (!isIdempotencyKey(header)) throw new AppError(IDEMPOTENCY_KEY_INVALID);
  return header;
}

/** Code-point order, the same on every machine. */
const compare = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);

/** JSON with every object's keys sorted, so the same value always has the same text. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (Array.isArray(value)) return `[${(value as unknown[]).map(canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value).sort(compare);
    return `{${keys
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export interface FingerprintInput {
  readonly method: string;
  readonly operationId: string;
  readonly params: Readonly<Record<string, string>>;
  /** The query as name and value pairs, in any order. */
  readonly query: readonly (readonly [string, string])[];
  /** The parsed body; `undefined` when the operation reads none. */
  readonly body: unknown;
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/**
 * The request fingerprint (decision D4): SHA-256 over canonical JSON of the method, the operation
 * id, the path parameters, the query pairs sorted and the parsed body. Headers, identifiers and the
 * caller are not part of it; the caller scopes the key instead.
 */
export function requestFingerprint(input: FingerprintInput): string {
  const query = [...input.query].sort((a, b) => compare(a[0], b[0]) || compare(a[1], b[1]));
  return sha256(
    canonicalJson({
      method: input.method,
      operation_id: input.operationId,
      params: input.params,
      query,
      body: input.body,
    }),
  );
}

/** The verified identity a key belongs to (FIX-PLAT-004's `AuthIdentity`). */
export interface IdempotencyActor {
  readonly provider: string;
  readonly subject: string;
}

/** The first 32 hexadecimal characters of SHA-256 over the identity: a caller's keys never meet another's. */
export function actorScope(actor: IdempotencyActor): string {
  return sha256(`${actor.provider}\n${actor.subject}`).slice(0, 32);
}

/** The `actor_id` text an HTTP record stores for its caller: `provider:subject`. */
const actorIdOf = (actor: IdempotencyActor): string => `${actor.provider}:${actor.subject}`;

const isActor = (value: unknown): value is IdempotencyActor =>
  isRecord(value) && typeof value.provider === 'string' && typeof value.subject === 'string';

/**
 * Deletes every HTTP idempotency record of the given verified identities, inside the caller's
 * transaction, and resolves the number deleted (FIX-ID-008, G-ID-008-1). A record keeps the
 * caller's `provider:subject` and a fingerprint of the request body for 30 days (FD-14 statement 8),
 * so the account erasure (ADR-0017) calls this with the person's identity references before it
 * deletes them, and the records go with the account. Only the `http:` namespace is touched; an empty
 * list sends no statement. It is the platform's own operation on its own table: the caller never
 * names the table.
 */
export async function forgetHttpRecordsOf(
  tx: Transaction,
  actors: readonly IdempotencyActor[],
): Promise<number> {
  if (!isTransaction(tx)) throw new TypeError('forgetHttpRecordsOf: tx must be a Transaction');
  if (!Array.isArray(actors) || !(actors as unknown[]).every(isActor)) {
    throw new TypeError(
      'forgetHttpRecordsOf: actors must be a list of verified identities { provider, subject }',
    );
  }
  if (actors.length === 0) return 0;
  const result = await tx.query(FORGET_HTTP_RECORDS_OF_SQL, [
    [...new Set(actors.map(actorIdOf))],
  ]);
  return result.rowCount;
}

/** The operation namespace of an HTTP operation's records. */
export function httpOperation(operationId: string): string {
  return `${HTTP_OPERATION_PREFIX}${operationId}`;
}

/** What an idempotent handler produced and what a replay returns: a success status and its data. */
export interface IdempotentResult {
  readonly status: number;
  readonly data?: JsonValue;
}

export interface RunIdempotentInput {
  readonly operationId: string;
  /** The client's key, already checked with `requireIdempotencyKey`. */
  readonly key: string;
  readonly actor: IdempotencyActor;
  /** `requestFingerprint` of the request. */
  readonly fingerprint: string;
}

export type IdempotentOutcome =
  | { readonly outcome: 'applied'; readonly result: IdempotentResult }
  | { readonly outcome: 'replayed'; readonly result: IdempotentResult };

function isTransaction(value: unknown): value is Transaction {
  return isRecord(value) && typeof value.query === 'function';
}

function readSnapshot(text: unknown): IdempotentResult {
  if (typeof text !== 'string')
    throw new Error('runIdempotent: a completed record carries no snapshot');
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed) || typeof parsed.status !== 'number') {
    throw new Error('runIdempotent: a completed record carries an unreadable snapshot');
  }
  return Object.freeze(
    parsed.data === undefined
      ? { status: parsed.status }
      : { status: parsed.status, data: parsed.data as JsonValue },
  );
}

/**
 * Runs an externally retried operation at most once per caller and key (FIX-API-003, decision D5),
 * inside the caller's transaction, which must also carry every effect of `handle`:
 *
 * 1. a committed, completed record is answered at once, without any lock: the same fingerprint
 *    returns its stored result as `replayed` without running `handle`; another fingerprint is
 *    `IDEMPOTENCY_KEY_REUSED`;
 * 2. otherwise a transaction-scoped advisory lock on the scoped key is tried, never waited for: not
 *    acquired means the same key is executing now, `IDEMPOTENCY_REQUEST_IN_PROGRESS` (retryable);
 *    acquired, the record is read again and answered as in step 1 if it completed meanwhile;
 * 3. otherwise the record is inserted `in_progress`, `handle` runs, and its result is stored
 *    `completed` before the caller commits.
 *
 * A `handle` that throws has its claim released and leaves the transaction to roll back, so only
 * committed successes are ever replayed (section 8); a committed record that is not completed is
 * stale (nothing holds its lock) and is released, so a key can never be stuck in progress. Programming errors are `TypeError`s before any statement.
 *
 * A record is honoured for 30 days from its first use (FD-14 statement 8; FIX-DATA-007 D5): the
 * claim stamps `expires_at` from the retention registry window, and a record past it (or, written
 * before FIX-DATA-007, past its creation plus the window) is treated as absent whether or not the
 * expiry job has deleted it yet. It is never replayed and never conflicts: under the lock it is
 * released and the request runs as a first request, replacing it in the same transaction. While the
 * class is deferred in the registry (the Ops Fallback), no record expires here and a claim stamps a
 * null `expires_at`.
 */
export async function runIdempotent(
  tx: Transaction,
  input: RunIdempotentInput,
  handle: () => Promise<IdempotentResult>,
): Promise<IdempotentOutcome> {
  if (!isTransaction(tx)) throw new TypeError('runIdempotent: tx must be a Transaction');
  if (!isRecord(input) || !isIdempotencyKey(input.key)) {
    throw new TypeError('runIdempotent: input.key must be a key accepted by requireIdempotencyKey');
  }
  if (typeof input.operationId !== 'string' || input.operationId === '') {
    throw new TypeError('runIdempotent: input.operationId must be a non-empty string');
  }
  if (!/^[0-9a-f]{64}$/.test(input.fingerprint)) {
    throw new TypeError('runIdempotent: input.fingerprint must be a requestFingerprint value');
  }
  const actor: unknown = input.actor;
  if (!isRecord(actor) || typeof actor.provider !== 'string' || typeof actor.subject !== 'string') {
    throw new TypeError(
      'runIdempotent: input.actor must be a verified identity { provider, subject }',
    );
  }
  if (typeof handle !== 'function') throw new TypeError('runIdempotent: handle must be a function');

  const operation = httpOperation(input.operationId);
  const scopedKey = `${actorScope(input.actor)}:${input.key}`;
  const expiryApplies = HTTP_RECORD_WINDOW !== null;
  const readRow = async () =>
    (
      await tx.query<{
        request_hash: string | null;
        status: string;
        response_snapshot_or_hash: string | null;
        expired: boolean;
      }>(READ_HTTP_RECORD_SQL, [
        operation,
        scopedKey,
        HTTP_RECORD_WINDOW?.years ?? null,
        HTTP_RECORD_WINDOW?.days ?? null,
      ])
    ).rows[0];
  // A deferred class (HTTP_RECORD_WINDOW null) expires nothing at request time either.
  const read = async () => {
    const row = await readRow();
    return row === undefined ? undefined : { ...row, expired: expiryApplies && row.expired };
  };

  // A committed, completed record never changes, so it is answered without the lock: parallel
  // retries of a finished request all get the committed result (section 8), never in-progress.
  const committed = await read();
  if (committed?.status === 'completed' && !committed.expired) {
    if (committed.request_hash !== input.fingerprint) throw new AppError(IDEMPOTENCY_KEY_REUSED);
    return Object.freeze({
      outcome: 'replayed',
      result: readSnapshot(committed.response_snapshot_or_hash),
    });
  }

  const lock = await tx.query<{ locked: boolean }>(TRY_KEY_LOCK_SQL, [
    `${operation}\n${scopedKey}`,
  ]);
  if (lock.rows[0]?.locked !== true) throw new AppError(IDEMPOTENCY_REQUEST_IN_PROGRESS);

  // Under the lock, read again: a request that held it may have committed in between.
  const record = await read();
  if (record?.expired === true) {
    // Past the window: the key is new again (FD-14 statement 8). Nothing holds its lock, so the
    // expired record is released and replaced below in this transaction.
    await tx.query(RELEASE_HTTP_RECORD_SQL, [operation, scopedKey]);
  } else if (record !== undefined) {
    if (record.request_hash !== input.fingerprint) throw new AppError(IDEMPOTENCY_KEY_REUSED);
    if (record.status === 'completed') {
      return Object.freeze({
        outcome: 'replayed',
        result: readSnapshot(record.response_snapshot_or_hash),
      });
    }
    // Holding the lock means nothing executes this key now, so a committed record that is not
    // completed (left by a caller that swallowed its handler's error, or marked failed) recorded no
    // success: it is released and the request executes, rather than answering in-progress forever.
    await tx.query(RELEASE_HTTP_RECORD_SQL, [operation, scopedKey]);
  }

  await tx.query(CLAIM_HTTP_RECORD_SQL, [
    operation,
    scopedKey,
    actorIdOf(input.actor),
    input.fingerprint,
    HTTP_RECORD_WINDOW?.years ?? null,
    HTTP_RECORD_WINDOW?.days ?? null,
  ]);
  let result: IdempotentResult;
  try {
    result = await handle();
  } catch (error) {
    // Release the claim before the error propagates, as consumeOnce does: a caller that swallows the
    // error and commits then stores no in-progress record. After a failed statement the transaction
    // is aborted and the release fails too, which is fine: that transaction cannot commit.
    await tx.query(RELEASE_HTTP_RECORD_SQL, [operation, scopedKey]).catch(() => undefined);
    throw error;
  }
  if (
    !isRecord(result) ||
    typeof result.status !== 'number' ||
    result.status < 200 ||
    result.status > 299
  ) {
    await tx.query(RELEASE_HTTP_RECORD_SQL, [operation, scopedKey]).catch(() => undefined);
    throw new TypeError('runIdempotent: handle must resolve a success result { status, data? }');
  }
  const snapshot = JSON.stringify(
    result.data === undefined
      ? { status: result.status }
      : { status: result.status, data: result.data },
  );
  await tx.query(COMPLETE_HTTP_RECORD_SQL, [operation, scopedKey, snapshot]);
  return Object.freeze({ outcome: 'applied', result: Object.freeze({ ...result }) });
}
