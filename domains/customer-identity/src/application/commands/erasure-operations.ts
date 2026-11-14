import type { Database, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { SYSTEM_ACTORS, actorViolation, systemActorId } from '@fixora/platform-events';
import { isRecord } from '@fixora/shared-types';

import { IDENTITY_ERASURE_OUT_OF_ORDER } from '../../domain/errors/identity-errors.js';
import {
  DELETION_DUE_CONSUMER,
  DELETION_REOPENED_CONSUMER,
  HARD_DELETE_ACTOR_KEY,
} from '../../domain/value-objects/erasure.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import { deletionRequestRepository } from '../../infrastructure/repositories/deletion-request-repository.js';
import { erasureIntentRepository } from '../../infrastructure/repositories/erasure-intent-repository.js';
import { type CommandRuntime, audit } from './command-support.js';
import { accountErasureRequestedEvent } from './erasure-events.js';
import { eraseUserPersonalData } from './erase-user.js';

/**
 * The operations of Identity's side of the two-phase deletion protocol (FIX-ID-006 Part B; ADR-0017):
 *
 * - phase 1, intent: `recordErasureIntent` (`USER_DELETION_DUE`) and `reopenErasureIntent` (a released
 *   hold) record the tombstone through this domain's own table and append `ACCOUNT_ERASURE_REQUESTED`
 *   through the transactional outbox in the same transaction. The user's data is untouched;
 * - phase 2 answers: `applyClearance` and `applyVeto` store Trust & Risk's decisions on the intent
 *   and move the deletion request (a veto holds it: `DUE` to `HELD`; a re-open releases it);
 * - phase 3, hard delete: `runErasureHardDeletePass` calls the existing `EraseUserPersonalData`.
 *
 * Fail closed: the only path to an erasure is an intent that is CLEARED (Trust & Risk recorded a
 * clearance carrying the end of a veto window that exists only when an ACTIVE
 * `trust-risk.deletion-veto-window` version was read) and whose window has ended on the injected
 * clock. Identity never computes the window and asks no hold question (the hold check is Trust &
 * Risk's own consumer). Every operation runs in the caller's transaction, refuses an actor other than
 * the one registered for it with a `TypeError` before any statement, and writes no personal data to a
 * log or an audit record (ids and states only).
 */

export type ErasureOutcome = 'applied' | 'skipped';

function actorOf(
  runtime: CommandRuntime,
  key: string,
  supplied: unknown,
  where: string,
): { readonly type: 'system'; readonly id: string } {
  const registry = runtime.systemActors?.registry ?? SYSTEM_ACTORS;
  const candidate = isRecord(supplied) ? supplied : {};
  const id = candidate.id;
  const expected = systemActorId(key, registry).toLowerCase();
  if (
    candidate.type !== 'system' ||
    typeof id !== 'string' ||
    actorViolation(candidate.type, id, registry) !== undefined
  ) {
    throw new TypeError(`${where}: actor must be the registered system actor ${key} (ADR-0012)`);
  }
  if (id.toLowerCase() !== expected) {
    throw new TypeError(`${where}: actor must be the registered system actor ${key} (ADR-0012)`);
  }
  return Object.freeze({ type: 'system' as const, id: expected });
}

/** `USER_DELETION_DUE`, phase 1: an intent for a user whose request is `DUE`. Idempotent. */
export async function recordErasureIntent(
  runtime: CommandRuntime,
  tx: Transaction,
  input: { readonly actor: unknown; readonly userId: string; readonly requestedAt: Date },
): Promise<ErasureOutcome> {
  const actor = actorOf(runtime, DELETION_DUE_CONSUMER, input.actor, 'recordErasureIntent');
  if (!isUuid(input.userId)) throw new TypeError('recordErasureIntent: userId must be a uuid');
  const account = await runtime.store.loadAccount(tx, input.userId);
  // an unknown or already erased user has nothing to erase
  if (account?.user.erasedAt !== null) return 'skipped';
  const request = await deletionRequestRepository.findOpen(tx, input.userId, true);
  // the event is only ever published for a DUE request; anything else is stale or forged
  if (request?.state !== 'DUE') return 'skipped';
  const intent = await erasureIntentRepository.record(tx, {
    userId: input.userId,
    requestId: request.id,
    requestedAt: input.requestedAt,
  });
  if (intent === undefined) return 'skipped';
  await runtime.outbox.append(tx, accountErasureRequestedEvent(actor, intent));
  await audit(runtime, tx, {
    actor,
    action: 'identity.erasure_intent.recorded',
    resource: { type: 'erasure_intent', id: intent.id },
    after: { state: intent.state, generation: intent.generation },
  });
  return 'applied';
}

/** A clearance of Trust & Risk: REQUESTED to CLEARED at the same generation; a stale one is skipped. */
export async function applyClearance(
  tx: Transaction,
  input: {
    readonly intentId: string;
    readonly generation: number;
    readonly windowEndsAt: Date;
    readonly decidedAt: Date;
  },
): Promise<ErasureOutcome> {
  const applied = await erasureIntentRepository.clear(tx, {
    id: input.intentId,
    generation: input.generation,
    windowEndsAt: input.windowEndsAt,
    decidedAt: input.decidedAt,
  });
  return applied === undefined ? 'skipped' : 'applied';
}

/**
 * A veto: freezes the intent (also from CLEARED: a hold wins at any time before the hard delete) and
 * holds the user's request, which the person still sees as due, without a reason (AC-07).
 */
export async function applyVeto(
  tx: Transaction,
  input: { readonly intentId: string; readonly generation: number },
): Promise<ErasureOutcome> {
  const applied = await erasureIntentRepository.veto(tx, {
    id: input.intentId,
    generation: input.generation,
  });
  if (applied === undefined) return 'skipped';
  // fail closed: an intent and its request move together; a request not in `DUE` rolls the veto back
  // and the delivery is retried until an operator looks (never a half-applied decision)
  const held = await deletionRequestRepository.hold(tx, applied.deletionRequestId);
  if (held === undefined) throw new TypeError('applyVeto: the deletion request is not DUE');
  return 'applied';
}

/**
 * The hold was released: the intent returns to REQUESTED at the next generation with a fresh
 * requested-at (a fresh veto window), the request is released to `DUE` and the intent is published
 * again. A re-open that reached the intent before the veto it follows is never consumed silently (it
 * would strand the intent in VETOED): it throws, so the delivery is retried and lands after the veto.
 */
export async function reopenErasureIntent(
  runtime: CommandRuntime,
  tx: Transaction,
  input: {
    readonly actor: unknown;
    readonly intentId: string;
    readonly generation: number;
    readonly requestedAt: Date;
  },
): Promise<ErasureOutcome> {
  const actor = actorOf(runtime, DELETION_REOPENED_CONSUMER, input.actor, 'reopenErasureIntent');
  const intent = await erasureIntentRepository.reopen(tx, {
    id: input.intentId,
    generation: input.generation,
    requestedAt: input.requestedAt,
  });
  if (intent === undefined) {
    const current = await erasureIntentRepository.find(tx, input.intentId);
    // REQUESTED: the re-open overtook its veto (the normal race). CLEARED at the same generation is
    // reachable only through a Trust & Risk producer bug (a re-open for an intent it cleared); it
    // deliberately retries to an operator failure record rather than being consumed (fail closed).
    if (
      current?.generation === input.generation &&
      (current.state === 'REQUESTED' || current.state === 'CLEARED')
    ) {
      throw new AppError(IDENTITY_ERASURE_OUT_OF_ORDER);
    }
    return 'skipped';
  }
  const released = await deletionRequestRepository.release(tx, intent.deletionRequestId);
  if (released === undefined)
    throw new TypeError('reopenErasureIntent: the deletion request is not HELD');
  await runtime.outbox.append(tx, accountErasureRequestedEvent(actor, intent));
  return 'applied';
}

// -- phase 3 -----------------------------------------------------------------------------------

export interface ErasureHardDeleteOptions {
  readonly actor: unknown;
  readonly batchSize: number;
  /** Aborts between intents, never inside one. */
  readonly signal?: AbortSignal;
}

export interface ErasureHardDeleteSummary {
  readonly examined: number;
  readonly erased: number;
  /** Intents left for the next pass: not cleared any more, window not over, or a failed statement. */
  readonly retained: number;
}

/**
 * Phase 3 (ADR-0017): erases the personal data of users whose intent is CLEARED and past its window
 * on the injected application clock. Each intent runs in a transaction of its own that first locks
 * the intent row `FOR UPDATE` and re-reads it: a veto already applied is seen and the intent is
 * skipped. The erasure is the existing `EraseUserPersonalData` (it keeps the anonymous internal id and
 * every audit row, FD-14 statements 2 and 3); the intent becomes DELETED and the request COMPLETED in
 * the same transaction; any failure rolls back and the intent stays for the next pass.
 *
 * What the lock does NOT promise: Trust & Risk only vetoes a decision that is still PENDING, so once an
 * intent is CLEARED no veto will arrive for it. From the clearance until the erasure succeeds a hold
 * placed on the subject is not noticed: the tolerance ADR-0017 accepts (FIX-DIAG-008 lead ruling Q-1).
 */
export async function runErasureHardDeletePass(
  runtime: CommandRuntime,
  database: Pick<Database, 'transaction'>,
  options: ErasureHardDeleteOptions,
): Promise<ErasureHardDeleteSummary> {
  const where = 'runErasureHardDeletePass';
  const actor = actorOf(runtime, HARD_DELETE_ACTOR_KEY, options.actor, where);
  if (!Number.isSafeInteger(options.batchSize) || options.batchSize < 1) {
    throw new TypeError(`${where}: batchSize must be a positive integer`);
  }
  const due = await database.transaction((tx) =>
    erasureIntentRepository.listDue(tx, runtime.clock(), options.batchSize),
  );
  let erased = 0;
  let retained = 0;
  for (const id of due) {
    if (options.signal?.aborted === true) {
      retained += 1;
      continue;
    }
    const outcome = await eraseOne(runtime, database, actor, id).catch((error: unknown) => {
      try {
        runtime.logger.warn('identity erasure retained an intent', {
          error_code: isRecord(error) && typeof error.code === 'string' ? error.code : 'UNKNOWN',
        });
      } catch {
        // a log never changes an outcome
      }
      return 'retained' as const;
    });
    if (outcome === 'erased') erased += 1;
    else retained += 1;
  }
  return Object.freeze({ examined: due.length, erased, retained });
}

/** One intent in its own transaction (exported for the lock-then-re-read test; not a contract). */
export async function eraseOne(
  runtime: CommandRuntime,
  database: Pick<Database, 'transaction'>,
  actor: { readonly type: 'system'; readonly id: string },
  intentId: string,
): Promise<'erased' | 'retained'> {
  return database.transaction(async (tx) => {
    const intent = await erasureIntentRepository.find(tx, intentId, true);
    const now = runtime.clock();
    if (
      intent?.state !== 'CLEARED' ||
      intent.windowEndsAt === null ||
      intent.windowEndsAt.getTime() > now.getTime()
    ) {
      return 'retained';
    }
    const result = await eraseUserPersonalData(runtime, tx, { actor, userId: intent.userId });
    // an absent or not-closed user is a fault, never a completion: the intent stays
    if (result.data.result !== 'erased' && result.data.result !== 'already-erased') {
      throw new TypeError('the user could not be erased');
    }
    await erasureIntentRepository.markDeleted(tx, { id: intent.id, deletedAt: now });
    const completed = await deletionRequestRepository.complete(tx, {
      id: intent.deletionRequestId,
      completedAt: now,
    });
    // fail closed: the erasure, the intent and the request complete together or not at all
    if (completed === undefined) throw new TypeError('the deletion request is not DUE or HELD');
    await audit(runtime, tx, {
      actor,
      action: 'identity.erasure_intent.completed',
      resource: { type: 'erasure_intent', id: intent.id },
      before: { state: intent.state },
      after: { state: 'DELETED', result: result.data.result },
    });
    return 'erased';
  });
}
