import { recordAuditEvent } from '@fixora/platform-audit';
import { AppError } from '@fixora/platform-errors';
import type { Transaction } from '@fixora/platform-database';
import {
  SYSTEM_ACTORS,
  type SystemActorRegistry,
  actorViolation,
  systemActorId,
} from '@fixora/platform-events';
import type { Logger } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import { isRecord } from '@fixora/shared-types';

import { HOME_WAITLIST_DELETION_OUT_OF_ORDER } from '../../domain/errors/home-errors.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import {
  ACCOUNT_DELETED_CONSUMER,
  CONSENT_WITHDRAWN_CONSUMER,
  DELETION_REOPENED_CONSUMER,
  HARD_DELETE_ACTOR_KEY,
  WAITLIST_CONSENT_TYPE,
  type WaitlistDeletionReason,
} from '../../domain/value-objects/waitlist-deletion.js';
import {
  type WaitlistDeletionRepository,
  waitlistDeletionRepository,
} from '../../infrastructure/repositories/waitlist-deletion-repository.js';
import { waitlistDeletionRequestedEvent } from './waitlist-deletion-events.js';

/**
 * The operations of the Home Intelligence side of the two-phase deletion protocol (FIX-HOME-007;
 * ADR-0017), for a user's waitlist entries:
 *
 * - phase 1, intent: `recordAccountDeletionIntent` (`USER_DELETION_DUE`),
 *   `recordConsentWithdrawalIntent` (`CONSENT_WITHDRAWN` for the waitlist consent) and
 *   `reopenIntent` (a released hold). Each records the tombstone through this domain's own table and
 *   appends `HOME_WAITLIST_DELETION_REQUESTED` through the transactional outbox in the same
 *   transaction. No entry is touched;
 * - phase 2 answers: `applyClearance` and `applyVeto` store Trust & Risk's decisions on the intent;
 * - phase 3, hard delete: `runWaitlistHardDeletePass`.
 *
 * Fail closed: the only path to a deletion is an intent that is CLEARED (Trust & Risk recorded a
 * clearance carrying the end of a veto window that exists only when an ACTIVE
 * `trust-risk.deletion-veto-window` version was read) and whose window has ended on the injected
 * clock. Any other state or a failed statement deletes nothing and is retried. Home asks no hold
 * question itself: the hold check is Trust & Risk's own consumer (ADR-0017).
 *
 * Every operation runs in the caller's transaction, refuses an actor other than the one registered
 * for it with a `TypeError` before any statement, and writes no ZIP code and no user id to a log or
 * an audit record.
 */

export interface WaitlistDeletionDeps {
  readonly outbox: Outbox;
  readonly logger?: Logger;
  /** The clock of consumers that stamp a requested-at; the system clock by default. */
  readonly clock?: () => Date;
  /** Test-only: a registry replacing `SYSTEM_ACTORS`. */
  readonly registry?: SystemActorRegistry;
  /** Test-only: a repository double. */
  readonly repository?: WaitlistDeletionRepository;
}

function repositoryOf(deps: WaitlistDeletionDeps): WaitlistDeletionRepository {
  return deps.repository ?? waitlistDeletionRepository;
}

function actorOf(
  deps: WaitlistDeletionDeps,
  key: string,
  supplied: unknown,
  where: string,
): { readonly type: 'system'; readonly id: string } {
  const registry = deps.registry ?? SYSTEM_ACTORS;
  const candidate = isRecord(supplied) ? supplied : {};
  const id = candidate.id;
  const expected = systemActorId(key, registry).toLowerCase();
  if (
    candidate.type !== 'system' ||
    typeof id !== 'string' ||
    actorViolation(candidate.type, id, registry) !== undefined ||
    id.toLowerCase() !== expected
  ) {
    throw new TypeError(`${where}: actor must be the registered system actor ${key} (ADR-0012)`);
  }
  return Object.freeze({ type: 'system' as const, id: expected });
}

const auditOptions = (deps: WaitlistDeletionDeps): { readonly registry?: SystemActorRegistry } =>
  deps.registry === undefined ? {} : { registry: deps.registry };

const isDate = (value: unknown): value is Date =>
  value instanceof Date && Number.isFinite(value.getTime());

export type DeletionOutcome = 'applied' | 'skipped';

async function recordIntent(
  deps: WaitlistDeletionDeps,
  tx: Transaction,
  where: string,
  actorKey: string,
  reason: WaitlistDeletionReason,
  input: {
    readonly actor: unknown;
    readonly userId: string;
    readonly requestedAt: Date;
    readonly entriesCutoffAt: Date;
  },
  reset: boolean,
): Promise<DeletionOutcome> {
  const actor = actorOf(deps, actorKey, input.actor, where);
  if (!isUuid(input.userId)) throw new TypeError(`${where}: userId must be a uuid`);
  if (!isDate(input.requestedAt) || !isDate(input.entriesCutoffAt)) {
    throw new TypeError(`${where}: requestedAt and entriesCutoffAt must be valid Dates`);
  }
  const intent = await repositoryOf(deps).recordIntent(tx, {
    userId: input.userId.toLowerCase(),
    reason,
    requestedAt: input.requestedAt,
    entriesCutoffAt: input.entriesCutoffAt,
    reset,
  });
  if (intent === undefined) return 'skipped';
  await deps.outbox.append(tx, waitlistDeletionRequestedEvent(actor, intent));
  await recordAuditEvent(
    tx,
    {
      actor,
      action: 'home.waitlist_deletion.intent_recorded',
      resource: { type: 'waitlist_deletion_intent', id: intent.id },
      after: { reason },
    },
    auditOptions(deps),
  );
  return 'applied';
}

export interface RecordIntentInput {
  readonly actor: unknown;
  readonly userId: string;
  /** The veto-window anchor: the consumer's clock. */
  readonly requestedAt: Date;
  /** The erasure cutoff: the event's effective instant (not the consumer's clock). */
  readonly entriesCutoffAt: Date;
}

/** `USER_DELETION_DUE`, phase 1: an intent for the user's waitlist entries, when there are any. Idempotent. */
export function recordAccountDeletionIntent(
  deps: WaitlistDeletionDeps,
  tx: Transaction,
  input: RecordIntentInput,
): Promise<DeletionOutcome> {
  return recordIntent(
    deps,
    tx,
    'recordAccountDeletionIntent',
    ACCOUNT_DELETED_CONSUMER,
    'ACCOUNT_DELETION',
    input,
    false, // a repeated account-deletion event is a replay, never a reset
  );
}

/**
 * `CONSENT_WITHDRAWN`, phase 1: for the waitlist consent only, an intent for the user's entries,
 * when there are any. Any other consent type is skipped. A later withdrawal while an intent of this
 * reason is open (REQUESTED, CLEARED or VETOED) is a PROTOCOL RESET: the erasure cutoff advances to
 * the later effective instant, the intent returns to REQUESTED at the next generation with the window
 * and decision cleared, and the intent is published again, so the later cutoff is never covered by a
 * clearance granted before it was set. An older or equal withdrawal is a replay and changes nothing.
 */
export function recordConsentWithdrawalIntent(
  deps: WaitlistDeletionDeps,
  tx: Transaction,
  input: RecordIntentInput & { readonly consentType: string },
): Promise<DeletionOutcome> {
  if (input.consentType !== WAITLIST_CONSENT_TYPE) {
    actorOf(deps, CONSENT_WITHDRAWN_CONSUMER, input.actor, 'recordConsentWithdrawalIntent');
    return Promise.resolve('skipped');
  }
  return recordIntent(
    deps,
    tx,
    'recordConsentWithdrawalIntent',
    CONSENT_WITHDRAWN_CONSUMER,
    'CONSENT_WITHDRAWN',
    input,
    true, // a later withdrawal while an intent is open is a protocol reset, never dropped
  );
}

// -- phase 2 answers ---------------------------------------------------------------------------

/** A clearance of Trust & Risk: REQUESTED to CLEARED at the same generation; a stale one is skipped. */
export async function applyClearance(
  deps: WaitlistDeletionDeps,
  tx: Transaction,
  input: {
    readonly intentId: string;
    readonly generation: number;
    readonly windowEndsAt: Date;
    readonly decidedAt: Date;
  },
): Promise<DeletionOutcome> {
  const applied = await repositoryOf(deps).applyClearance(tx, {
    id: input.intentId,
    generation: input.generation,
    windowEndsAt: input.windowEndsAt,
    decidedAt: input.decidedAt,
  });
  return applied === undefined ? 'skipped' : 'applied';
}

/** A veto: freezes the intent (also from CLEARED: a hold wins at any time before the hard delete). */
export async function applyVeto(
  deps: WaitlistDeletionDeps,
  tx: Transaction,
  input: { readonly intentId: string; readonly generation: number },
): Promise<DeletionOutcome> {
  const applied = await repositoryOf(deps).applyVeto(tx, {
    id: input.intentId,
    generation: input.generation,
  });
  return applied === undefined ? 'skipped' : 'applied';
}

/**
 * The hold was released: the intent returns to REQUESTED at the next generation with a fresh
 * requested-at, so it gets a fresh veto window, and is published again. A re-open that reached the
 * intent before the veto it follows is never consumed silently (it would strand the intent in
 * VETOED): it throws, so the delivery is retried and lands after the veto applied.
 */
export async function reopenIntent(
  deps: WaitlistDeletionDeps,
  tx: Transaction,
  input: {
    readonly actor: unknown;
    readonly intentId: string;
    readonly generation: number;
    readonly requestedAt: Date;
  },
): Promise<DeletionOutcome> {
  const actor = actorOf(deps, DELETION_REOPENED_CONSUMER, input.actor, 'reopenIntent');
  const repository = repositoryOf(deps);
  const intent = await repository.reopen(tx, {
    id: input.intentId,
    generation: input.generation,
    requestedAt: input.requestedAt,
  });
  if (intent === undefined) {
    const current = await repository.findIntent(tx, input.intentId);
    if (
      current?.generation === input.generation &&
      (current.state === 'REQUESTED' || current.state === 'CLEARED')
    ) {
      throw new AppError(HOME_WAITLIST_DELETION_OUT_OF_ORDER);
    }
    return 'skipped';
  }
  await deps.outbox.append(tx, waitlistDeletionRequestedEvent(actor, intent));
  return 'applied';
}

// -- phase 3 -----------------------------------------------------------------------------------

export interface WaitlistHardDeleteOptions {
  readonly actor: unknown;
  readonly batchSize: number;
  /** Aborts between intents, never inside one. */
  readonly signal?: AbortSignal;
}

export interface WaitlistHardDeleteSummary {
  readonly examined: number;
  readonly deleted: number;
  /** Intents left for the next pass: not cleared any more, window not over, or a failed statement. */
  readonly retained: number;
}

export interface WaitlistHardDeleteRuntime extends WaitlistDeletionDeps {
  /** One transaction per intent; the intent's row lock is held across the deletion. */
  readonly database: { transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> };
}

/**
 * Phase 3 (ADR-0017): deletes the entries of intents that are CLEARED and past their window on the
 * injected application clock. Each intent runs in a transaction of its own that first locks the
 * intent row `FOR UPDATE` and re-reads it: a veto already applied is seen and the intent is skipped.
 * Only entries created at or before the intent's requested-at are deleted. One audit row per entry
 * (entry id and market only) is written in the same transaction; any failure rolls back and the
 * intent stays for the next pass.
 *
 * What the lock does NOT promise: Trust & Risk only ever vetoes a decision that is still PENDING, so
 * once an intent is CLEARED no veto will arrive for it. From the clearance until a delete succeeds a
 * hold placed on the subject is not noticed: the tolerance ADR-0017 accepts (lead ruling Q-1 of
 * FIX-DIAG-008), and unbounded while the statement keeps failing (runbook).
 */
export async function runWaitlistHardDeletePass(
  runtime: WaitlistHardDeleteRuntime,
  options: WaitlistHardDeleteOptions,
): Promise<WaitlistHardDeleteSummary> {
  const where = 'runWaitlistHardDeletePass';
  const actor = actorOf(runtime, HARD_DELETE_ACTOR_KEY, options.actor, where);
  if (!Number.isSafeInteger(options.batchSize) || options.batchSize < 1) {
    throw new TypeError(`${where}: batchSize must be a positive integer`);
  }
  const repository = repositoryOf(runtime);
  const clock = runtime.clock ?? (() => new Date());
  const due = await runtime.database.transaction((tx) =>
    repository.listDue(tx, clock(), options.batchSize),
  );
  let deleted = 0;
  let retained = 0;
  for (const id of due) {
    if (options.signal?.aborted === true) {
      retained += 1;
      continue;
    }
    const outcome = await deleteOne(runtime, repository, actor, id, clock).catch(
      (error: unknown) => {
        try {
          runtime.logger?.warn('home waitlist hard delete retained an intent', {
            error_code: isRecord(error) && typeof error.code === 'string' ? error.code : 'UNKNOWN',
          });
        } catch {
          // a log never changes an outcome
        }
        return 'retained' as const;
      },
    );
    if (outcome === 'deleted') deleted += 1;
    else retained += 1;
  }
  return Object.freeze({ examined: due.length, deleted, retained });
}

async function deleteOne(
  runtime: WaitlistHardDeleteRuntime,
  repository: WaitlistDeletionRepository,
  actor: { readonly type: 'system'; readonly id: string },
  intentId: string,
  clock: () => Date,
): Promise<'deleted' | 'retained'> {
  return runtime.database.transaction(async (tx) => {
    const intent = await repository.findIntent(tx, intentId, true);
    const now = clock();
    if (
      intent?.state !== 'CLEARED' ||
      intent.windowEndsAt === null ||
      intent.windowEndsAt.getTime() > now.getTime()
    ) {
      return 'retained';
    }
    if (intent.userId === null) throw new TypeError('a cleared intent has no user');
    const removed = await repository.deleteEntriesUpTo(tx, {
      userId: intent.userId,
      cutoff: intent.entriesCutoffAt,
    });
    for (const entry of removed) {
      await recordAuditEvent(
        tx,
        {
          actor,
          action: 'home.waitlist_entry.remove',
          resource: { type: 'waitlist_entry', id: entry.id },
          before: { waitlist_entry_id: entry.id, market_id: entry.marketId },
        },
        auditOptions(runtime),
      );
    }
    await repository.markIntentDeleted(tx, { id: intent.id, deletedAt: now });
    // one summary row per intent as well, counts and closed values only
    await recordAuditEvent(
      tx,
      {
        actor,
        action: 'home.waitlist_deletion.completed',
        resource: { type: 'waitlist_deletion_intent', id: intent.id },
        after: { reason: intent.reason, deleted: removed.length },
      },
      auditOptions(runtime),
    );
    return 'deleted';
  });
}
