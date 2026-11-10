import { randomUUID } from 'node:crypto';

import type { ProviderCallContext } from '@fixora/platform-adapters';
import { recordAuditEvent } from '@fixora/platform-audit';
import type { Transaction } from '@fixora/platform-database';
import {
  SYSTEM_ACTORS,
  type SystemActorRegistry,
  actorViolation,
  systemActorId,
} from '@fixora/platform-events';
import type { Logger } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import { RETENTION_EXPIRY_ACTOR_KEY } from '@fixora/platform-retention';
import type { ObjectStore } from '@fixora/platform-storage';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import { DIAGNOSIS_DELETION_OUT_OF_ORDER } from '../../domain/errors/diagnosis-errors.js';

import {
  ANONYMISED_USER_ID,
  CONSENT_WITHDRAWN_CONSUMER,
  DELETION_REOPENED_CONSUMER,
  HARD_DELETE_ACTOR_KEY,
  MEDIA_CONSENT_TYPES,
  USER_DELETION_DUE_CONSUMER,
} from '../../domain/value-objects/deletion.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import {
  type DeletionIntent,
  type DeletionRepository,
  deletionRepository,
} from '../../infrastructure/repositories/deletion-repository.js';
import { deletionCompletedEvent, deletionRequestedEvent } from './deletion-events.js';

/**
 * The operations of the Diagnosis side of the two-phase deletion protocol (FIX-DIAG-008; ADR-0017):
 *
 * - phase 1, intent: `recordRetentionIntents` (the retention class), `recordAccountDeletionIntents`
 *   (`USER_DELETION_DUE`) and `reopenIntent` (a released hold). Each records tombstones through this
 *   domain's own tables and appends `DIAGNOSIS_MEDIA_DELETION_REQUESTED` through the transactional
 *   outbox in the same transaction. No byte and no personal row is touched;
 * - phase 2 answers: `applyClearance` and `applyVeto` store Trust & Risk's decisions on the intent;
 * - phase 3, hard delete: `runHardDeletePass`.
 *
 * Fail closed: the only path to a deletion is an intent that is CLEARED (Trust & Risk recorded a
 * clearance carrying the end of a veto window that exists only when an ACTIVE
 * `trust-risk.deletion-veto-window` version was read) and whose window has ended on the database
 * clock. Any other state, a failed read or a failed storage call deletes nothing and is retried.
 *
 * Every operation runs in the caller's transaction, refuses an actor other than the one registered
 * for it with a `TypeError` before any statement, and writes no identifier of a person or an object
 * to a log, an event or an audit record.
 */

export interface DeletionDeps {
  readonly outbox: Outbox;
  readonly logger?: Logger;
  /** The clock of consumers that stamp a requested-at; the system clock by default. */
  readonly clock?: () => Date;
  /** Test-only: a registry replacing `SYSTEM_ACTORS`. */
  readonly registry?: SystemActorRegistry;
  /** Test-only: a repository double. */
  readonly repository?: DeletionRepository;
}

function repositoryOf(deps: DeletionDeps): DeletionRepository {
  return deps.repository ?? deletionRepository;
}

function actorOf(deps: DeletionDeps, key: string, supplied: unknown, where: string) {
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

const isDate = (value: unknown): value is Date =>
  value instanceof Date && Number.isFinite(value.getTime());

async function publishRequested(
  deps: DeletionDeps,
  tx: Transaction,
  actor: { readonly type: 'system'; readonly id: string },
  intents: readonly DeletionIntent[],
): Promise<void> {
  for (const intent of intents) await deps.outbox.append(tx, deletionRequestedEvent(actor, intent));
}

// -- phase 1 ----------------------------------------------------------------------------------

export interface RecordRetentionIntentsInput {
  /** Must be the `retention-expiry` system actor. */
  readonly actor: unknown;
  /** The cutoff the retention job computed from the registry window. */
  readonly cutoff: Date;
  readonly batchSize: number;
  /** The database instant of the run: the intents' requested-at. */
  readonly requestedAt: Date;
}

/**
 * Retention expiry, phase 1 only: records an intent for each raw-media asset of a case that closed
 * before the cutoff, at most `batchSize`, and returns how many. Deletes nothing.
 */
export async function recordRetentionIntents(
  deps: DeletionDeps,
  tx: Transaction,
  input: RecordRetentionIntentsInput,
): Promise<{ readonly recorded: number }> {
  const where = 'recordRetentionIntents';
  const actor = actorOf(deps, RETENTION_EXPIRY_ACTOR_KEY, input.actor, where);
  if (!isDate(input.cutoff) || !isDate(input.requestedAt)) {
    throw new TypeError(`${where}: cutoff and requestedAt must be valid Dates`);
  }
  if (!Number.isSafeInteger(input.batchSize) || input.batchSize < 1) {
    throw new TypeError(`${where}: batchSize must be a positive integer`);
  }
  const intents = await repositoryOf(deps).recordRetentionIntents(tx, {
    cutoff: input.cutoff,
    batchSize: input.batchSize,
    requestedAt: input.requestedAt,
  });
  await publishRequested(deps, tx, actor, intents);
  return Object.freeze({ recorded: intents.length });
}

export interface RecordAccountDeletionIntentsInput {
  readonly actor: unknown;
  readonly userId: string;
  readonly requestedAt: Date;
}

/**
 * `USER_DELETION_DUE`, phase 1: intents for the user's personal media (diagnosis photos included)
 * and for the personal data of their cases. Anonymised property facts are not selected: they are not
 * in the scope of any intent. Idempotent.
 */
export async function recordAccountDeletionIntents(
  deps: DeletionDeps,
  tx: Transaction,
  input: RecordAccountDeletionIntentsInput,
): Promise<{ readonly media: number; readonly personalData: number }> {
  const where = 'recordAccountDeletionIntents';
  const actor = actorOf(deps, USER_DELETION_DUE_CONSUMER, input.actor, where);
  if (!isUuid(input.userId)) throw new TypeError(`${where}: userId must be a uuid`);
  if (!isDate(input.requestedAt)) throw new TypeError(`${where}: requestedAt must be a valid Date`);
  const intents = await repositoryOf(deps).recordAccountDeletionIntents(tx, {
    userId: input.userId.toLowerCase(),
    requestedAt: input.requestedAt,
  });
  await publishRequested(deps, tx, actor, intents);
  const result = {
    media: intents.filter((intent) => intent.scope === 'MEDIA_ASSET').length,
    personalData: intents.filter((intent) => intent.scope === 'PERSONAL_DATA').length,
  };
  if (intents.length > 0) {
    await recordAuditEvent(tx, {
      actor,
      action: 'diagnosis.account_deletion.intents_recorded',
      resource: { type: 'diagnosis-deletion-intent', id: randomUUID() },
      after: { media: result.media, personal_data: result.personalData },
    });
  }
  return Object.freeze(result);
}

// -- phase 2 answers ---------------------------------------------------------------------------

export type DecisionOutcome = 'applied' | 'skipped';

/** A clearance of Trust & Risk: REQUESTED to CLEARED at the same generation; a stale one is skipped. */
export async function applyClearance(
  deps: DeletionDeps,
  tx: Transaction,
  input: {
    readonly intentId: string;
    readonly generation: number;
    readonly windowEndsAt: Date;
    readonly decidedAt: Date;
  },
): Promise<DecisionOutcome> {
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
  deps: DeletionDeps,
  tx: Transaction,
  input: { readonly intentId: string; readonly generation: number },
): Promise<DecisionOutcome> {
  const applied = await repositoryOf(deps).applyVeto(tx, {
    id: input.intentId,
    generation: input.generation,
  });
  return applied === undefined ? 'skipped' : 'applied';
}

/**
 * The hold was released: the intent returns to REQUESTED at the next generation with a fresh
 * requested-at, so it gets a fresh veto window (lead ruling under ADR-0017), and is published again.
 */
export async function reopenIntent(
  deps: DeletionDeps,
  tx: Transaction,
  input: {
    readonly actor: unknown;
    readonly intentId: string;
    readonly generation: number;
    readonly requestedAt: Date;
  },
): Promise<DecisionOutcome> {
  const actor = actorOf(deps, DELETION_REOPENED_CONSUMER, input.actor, 'reopenIntent');
  const intent = await repositoryOf(deps).reopen(tx, {
    id: input.intentId,
    generation: input.generation,
    requestedAt: input.requestedAt,
  });
  if (intent === undefined) {
    // a re-open that reached the intent before the veto it follows is never consumed silently: it
    // would strand the intent in VETOED. A retryable refusal makes the delivery back off and land
    // after the veto applied; any other state (already re-opened, deleted, unknown) is a replay.
    const current = await repositoryOf(deps).findIntent(tx, input.intentId);
    if (
      current !== undefined &&
      current.generation === input.generation &&
      (current.state === 'REQUESTED' || current.state === 'CLEARED')
    ) {
      throw new AppError(DIAGNOSIS_DELETION_OUT_OF_ORDER);
    }
    return 'skipped';
  }
  await publishRequested(deps, tx, actor, [intent]);
  return 'applied';
}

// -- consent withdrawal ------------------------------------------------------------------------

/**
 * `CONSENT_WITHDRAWN` for media capture, audio narration or AI training: records the block-new-use
 * flag (OD-DIAG-004-01 default: stored data is kept and nothing is deleted). Any other consent type
 * is skipped. Idempotent.
 */
export async function recordMediaConsentWithdrawal(
  deps: DeletionDeps,
  tx: Transaction,
  input: {
    readonly actor: unknown;
    readonly userId: string;
    readonly consentType: string;
    readonly effectiveAt: Date;
  },
): Promise<DecisionOutcome> {
  actorOf(deps, CONSENT_WITHDRAWN_CONSUMER, input.actor, 'recordMediaConsentWithdrawal');
  if (!(MEDIA_CONSENT_TYPES as readonly string[]).includes(input.consentType)) return 'skipped';
  if (!isUuid(input.userId))
    throw new TypeError('recordMediaConsentWithdrawal: userId must be a uuid');
  const recorded = await repositoryOf(deps).recordMediaUseBlock(tx, {
    userId: input.userId.toLowerCase(),
    consentType: input.consentType,
    blockedAt: input.effectiveAt,
  });
  return recorded ? 'applied' : 'skipped';
}

// -- phase 3 -----------------------------------------------------------------------------------

export interface HardDeleteOptions {
  readonly actor: unknown;
  readonly store: ObjectStore;
  /** The deadline of one object-store call, in milliseconds. A caller-supplied setting. */
  readonly storageTimeoutMs: number;
  readonly batchSize: number;
  /** Aborts between intents, never inside one. */
  readonly signal?: AbortSignal;
}

export interface HardDeleteSummary {
  readonly examined: number;
  readonly deleted: number;
  /** Intents left for the next pass: a failed storage call, or one vetoed while the pass ran. */
  readonly retained: number;
}

export interface HardDeleteRuntime extends DeletionDeps {
  /** One transaction per intent; the intent's row lock is held across the storage call. */
  readonly database: { transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> };
  readonly clock?: () => Date;
}

/**
 * Phase 3 (ADR-0017): hard-deletes intents that are CLEARED and past their window on the injected
 * application clock (`clock`, the system clock in production). Each intent runs in a transaction
 * of its own that first locks the intent row `FOR UPDATE` and re-reads it: a veto already applied
 * to the intent is seen and the intent is skipped. For a media intent the asset's bucket must be the
 * store's bucket (a misconfigured store would otherwise answer "absent" for an object it never held),
 * the object is deleted through the storage adapter (absent is success) and the row is marked
 * DELETED only after the adapter confirmed and exactly one row changed; any failure rolls the
 * transaction back and the intent stays for the next pass. For the personal-data intent the user's
 * answers, transcripts and reviewer notes are removed and the case shell keeps the home record with
 * the person link anonymised. Each deletion writes one audit record (counts and closed values only)
 * and appends `DIAGNOSIS_MEDIA_DELETED`.
 *
 * What the lock does NOT promise (stated so nobody leans on it): Trust & Risk only ever vetoes a
 * decision that is still PENDING, so once an intent is CLEARED no veto will arrive for it, and the
 * lock has nothing to order. From the clearance until a delete succeeds, a hold placed on the
 * subject is not noticed: that exposure is the tolerance ADR-0017 accepts (lead ruling Q-1), and it
 * is unbounded while the storage call keeps failing (runbook, "The exposure window").
 */
export async function runHardDeletePass(
  runtime: HardDeleteRuntime,
  options: HardDeleteOptions,
): Promise<HardDeleteSummary> {
  const where = 'runHardDeletePass';
  const actor = actorOf(runtime, HARD_DELETE_ACTOR_KEY, options.actor, where);
  if (!Number.isSafeInteger(options.batchSize) || options.batchSize < 1) {
    throw new TypeError(`${where}: batchSize must be a positive integer`);
  }
  if (!Number.isSafeInteger(options.storageTimeoutMs) || options.storageTimeoutMs < 1) {
    throw new TypeError(`${where}: storageTimeoutMs must be a positive integer`);
  }
  const repository = repositoryOf(runtime);
  const clock = runtime.clock ?? (() => new Date());
  const runId = randomUUID();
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
    const outcome = await deleteOne(runtime, options, repository, actor, runId, id, clock).catch(
      (error: unknown) => {
        try {
          runtime.logger?.warn('diagnosis hard delete retained an intent', {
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
  runtime: HardDeleteRuntime,
  options: HardDeleteOptions,
  repository: DeletionRepository,
  actor: { readonly type: 'system'; readonly id: string },
  runId: string,
  intentId: string,
  clock: () => Date,
): Promise<'deleted' | 'retained'> {
  return runtime.database.transaction(async (tx) => {
    const intent = await repository.findIntent(tx, intentId, true);
    const now = clock();
    // re-checked under the lock: anything but CLEARED (a veto arrived) or a window not yet over
    // (the clock moved back, or the row was re-opened) leaves the intent alone
    if (
      intent?.state !== 'CLEARED' ||
      intent.windowEndsAt === null ||
      intent.windowEndsAt.getTime() > now.getTime()
    ) {
      return 'retained';
    }
    if (intent.scope === 'MEDIA_ASSET') {
      if (intent.mediaAssetId === null) throw new TypeError('a media intent has no asset');
      const asset = await repository.findAsset(tx, intent.mediaAssetId);
      if (asset === undefined) throw new TypeError('the asset of a media intent is missing');
      // a store for another bucket would answer "absent" for an object it never held
      if (asset.bucket !== options.store.bucket) {
        throw new TypeError('the asset is in another bucket than the configured store');
      }
      const context: ProviderCallContext = {
        correlationId: randomUUID(),
        cancellation: AbortSignal.timeout(options.storageTimeoutMs),
      };
      // the object is gone (a 2xx or a 404) before the row says so; a failure throws and rolls back
      await options.store.delete(asset.objectKey, context);
      await repository.markAssetDeleted(tx, {
        id: asset.id,
        anonymisedUserId: ANONYMISED_USER_ID,
      });
    } else {
      if (intent.userId === null) throw new TypeError('a personal-data intent has no user');
      await repository.deletePersonalData(tx, {
        userId: intent.userId,
        anonymisedUserId: ANONYMISED_USER_ID,
      });
    }
    const stored = await repository.markIntentDeleted(tx, { id: intent.id, deletedAt: now });
    await recordAuditEvent(tx, {
      actor,
      action: 'diagnosis.deletion.completed',
      resource: { type: 'diagnosis-deletion-intent', id: runId },
      after: { scope: stored.scope, reason: stored.reason, deleted: 1 },
    });
    await runtime.outbox.append(tx, deletionCompletedEvent(actor, stored, now));
    return 'deleted';
  });
}
