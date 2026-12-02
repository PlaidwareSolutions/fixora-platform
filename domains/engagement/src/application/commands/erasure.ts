import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import {
  type ConsumerEffect,
  type EventConsumer,
  defineEventConsumer,
} from '@fixora/platform-idempotency';

import { activeRetentionClass, windowParams } from '@fixora/platform-retention';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import type { ErasureIntent } from '../../domain/aggregates/model.js';
import { ENGAGEMENT_ERASURE_OUT_OF_ORDER } from '../../domain/errors/engagement-event-errors.js';
import { isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { actorIdOf } from './consumers.js';
import type { EngagementRuntime } from './runtime.js';

/**
 * The Engagement erasure participant (FIX-ENG-004 plan D-12; ADR-0017; FD-14 statements 2 and 3).
 * Engagement follows the ACCOUNT's own intent rather than publishing one of its own (no event the
 * catalog lacks is invented; OD-ENG-004-02):
 *
 * - phase 1: `engagement.deletion-due` (`USER_DELETION_DUE`) records the Engagement tombstone of the
 *   user, `REQUESTED`; `engagement.erasure-requested` (`ACCOUNT_ERASURE_REQUESTED`) links it to the
 *   account intent and its generation, creating it if that event arrived first, and re-opens a
 *   `VETOED` tombstone on a higher generation. Nothing is touched;
 * - phase 2: `engagement.deletion-cleared` and `engagement.deletion-vetoed` store Trust & Risk's
 *   answer for that account intent (`source_domain = customer-identity`); another domain's decision
 *   is skipped, and a decision for an intent or generation not yet seen is the retryable
 *   `ENGAGEMENT_ERASURE_OUT_OF_ORDER` (the delivery waits for the request);
 * - phase 3: `runErasureHardDeletePass` (actor `engagement.erasure-hard-delete`) erases, for each
 *   tombstone CLEARED and past its window, under a row lock and a re-read, the user's delivery
 *   attempts, notifications, preference projections and review requests, and marks it `DELETED`.
 *   The database admits those deletes only in that case (`engagement.reject_delete_unless_erased`).
 *
 * Kept: suppressions (whether one outlives the account is OD-W7-14; fail closed: never message the
 * person), audit rows and outbox rows; each refers to the person by the internal id alone, which
 * Customer & Identity's erasure makes anonymous (FD-14 statement 3). The veto window is Trust &
 * Risk's (it computed `window_ends_at` from its decided policy); nothing here computes it.
 */

export const ERASURE_CONSUMERS = Object.freeze({
  deletionDue: 'engagement.deletion-due',
  erasureRequested: 'engagement.erasure-requested',
  cleared: 'engagement.deletion-cleared',
  vetoed: 'engagement.deletion-vetoed',
} as const);
export const ERASURE_HARD_DELETE_ACTOR = 'engagement.erasure-hard-delete';
/** The `source_domain` of the account intent in a Trust & Risk decision. */
export const ACCOUNT_SOURCE_DOMAIN = 'customer-identity';

const lower = (value: unknown): unknown =>
  typeof value === 'string' ? value.toLowerCase() : value;

function fieldsOf(
  event: EventEnvelope,
  consumer: string,
  fields: readonly string[],
): Readonly<Record<string, unknown>> {
  const payload: unknown = event.payload;
  if (!isRecord(payload) || fields.some((field) => payload[field] === undefined)) {
    throw new TypeError(`${consumer}: the payload lacks a required field`);
  }
  return payload;
}

const uuidOf = (payload: Readonly<Record<string, unknown>>, field: string, consumer: string) => {
  const id = lower(payload[field]);
  if (!isUuid(id)) throw new TypeError(`${consumer}: ${field} is not a uuid`);
  return id;
};

const dateOf = (value: unknown, consumer: string): Date => {
  const date = typeof value === 'string' ? new Date(value) : new Date(Number.NaN);
  if (!Number.isFinite(date.getTime())) throw new TypeError(`${consumer}: an instant is invalid`);
  return date;
};

const generationOf = (value: unknown, consumer: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`${consumer}: the generation is invalid`);
  }
  return value;
};

async function audit(
  runtime: EngagementRuntime,
  tx: Transaction,
  key: string,
  action: string,
  intent: ErasureIntent,
  before: string | null,
): Promise<void> {
  await runtime.audit(tx, {
    actor: { type: 'system', id: actorIdOf(runtime, key) },
    action,
    resource: { type: 'erasure_intent', id: intent.id },
    ...(before === null ? {} : { before: { phase: before } }),
    after: { phase: intent.phase, generation: intent.generation },
  });
}

const fields = (intent: ErasureIntent) => ({
  id: intent.id,
  version: intent.version,
  phase: intent.phase,
  accountIntentId: intent.accountIntentId,
  generation: intent.generation,
  requestedAt: intent.requestedAt,
  erasableFrom: intent.erasableFrom,
  decidedAt: intent.decidedAt,
  deletedAt: intent.deletedAt,
});

/** Phase 1 (`USER_DELETION_DUE`): the tombstone, or the one that already exists. */
async function onDeletionDue(
  runtime: EngagementRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = ERASURE_CONSUMERS.deletionDue;
  const payload = fieldsOf(event, name, ['user_id', 'effective_at']);
  const userId = uuidOf(payload, 'user_id', name);
  const { created, intent } = await runtime.erasures.openIntent(tx, {
    userId,
    accountIntentId: null,
    generation: 1,
    requestedAt: runtime.clock(),
  });
  if (!created) return 'skipped';
  await audit(runtime, tx, name, 'engagement.erasure.requested', intent, null);
  return 'applied';
}

/**
 * Phase 1 (`ACCOUNT_ERASURE_REQUESTED`): link the tombstone to the account intent and generation. A
 * higher generation is a re-open of the account's intent (its hold was released): a VETOED tombstone
 * returns to REQUESTED with a fresh request instant and no window.
 */
async function onErasureRequested(
  runtime: EngagementRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = ERASURE_CONSUMERS.erasureRequested;
  const payload = fieldsOf(event, name, ['intent_id', 'generation', 'user_id', 'requested_at']);
  const accountIntentId = uuidOf(payload, 'intent_id', name);
  const userId = uuidOf(payload, 'user_id', name);
  const generation = generationOf(payload.generation, name);
  const requestedAt = runtime.clock();
  const known = await runtime.erasures.findIntentByAccountIntent(tx, accountIntentId);
  const { created, intent } =
    known === undefined
      ? await runtime.erasures.openIntent(tx, { userId, accountIntentId, generation, requestedAt })
      : { created: false, intent: known };
  if (intent.userId !== userId)
    throw new TypeError(`${name}: the account intent names another user`);
  if (created) {
    await audit(runtime, tx, name, 'engagement.erasure.requested', intent, null);
    return 'applied';
  }
  if (intent.phase === 'DELETED' || generation < intent.generation) return 'skipped';
  if (intent.accountIntentId === null) {
    // the tombstone of USER_DELETION_DUE: now it knows the account intent it follows
    const linked = await runtime.erasures.saveIntent(tx, {
      ...fields(intent),
      accountIntentId,
      generation,
    });
    await audit(runtime, tx, name, 'engagement.erasure.linked', linked, intent.phase);
    return 'applied';
  }
  if (intent.accountIntentId !== accountIntentId) {
    throw new TypeError(`${name}: the user's open tombstone follows another account intent`);
  }
  if (generation === intent.generation) return 'skipped';
  if (intent.phase !== 'VETOED') {
    // a higher generation only follows a veto; anything else is a producer fault for an operator
    throw new AppError(ENGAGEMENT_ERASURE_OUT_OF_ORDER);
  }
  const reopened = await runtime.erasures.saveIntent(tx, {
    ...fields(intent),
    phase: 'REQUESTED',
    generation,
    requestedAt,
    erasableFrom: null,
    decidedAt: null,
  });
  await audit(runtime, tx, name, 'engagement.erasure.reopened', reopened, intent.phase);
  return 'applied';
}

/** The tombstone a Trust & Risk decision answers, or why it is skipped or retried. */
async function decided(
  runtime: EngagementRuntime,
  tx: Transaction,
  event: EventEnvelope,
  name: string,
  extra: readonly string[],
): Promise<
  | { readonly skip: true }
  | {
      readonly skip: false;
      readonly intent: ErasureIntent;
      readonly payload: Readonly<Record<string, unknown>>;
    }
> {
  const payload = fieldsOf(event, name, [
    'intent_id',
    'generation',
    'source_domain',
    'decided_at',
    ...extra,
  ]);
  // Trust & Risk answers every deleting domain; only the account's intents are followed here
  if (payload.source_domain !== ACCOUNT_SOURCE_DOMAIN) return { skip: true };
  const accountIntentId = uuidOf(payload, 'intent_id', name);
  const generation = generationOf(payload.generation, name);
  const intent = await runtime.erasures.findIntentByAccountIntent(tx, accountIntentId);
  // not yet linked (the request is still on its way) or a generation not yet seen: retried
  if (intent === undefined || generation > intent.generation) {
    throw new AppError(ENGAGEMENT_ERASURE_OUT_OF_ORDER);
  }
  // a stale generation, or a tombstone already past the decision
  if (generation < intent.generation || intent.phase === 'DELETED') return { skip: true };
  return { skip: false, intent, payload };
}

async function onCleared(
  runtime: EngagementRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = ERASURE_CONSUMERS.cleared;
  const found = await decided(runtime, tx, event, name, ['window_ends_at']);
  if (found.skip) return 'skipped';
  const { intent, payload } = found;
  // only a REQUESTED tombstone is cleared; a veto that arrived first wins (ADR-0017)
  if (intent.phase !== 'REQUESTED') return 'skipped';
  const cleared = await runtime.erasures.saveIntent(tx, {
    ...fields(intent),
    phase: 'CLEARED',
    erasableFrom: dateOf(payload.window_ends_at, name),
    decidedAt: dateOf(payload.decided_at, name),
  });
  await audit(runtime, tx, name, 'engagement.erasure.cleared', cleared, intent.phase);
  return 'applied';
}

async function onVetoed(
  runtime: EngagementRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = ERASURE_CONSUMERS.vetoed;
  const found = await decided(runtime, tx, event, name, []);
  if (found.skip) return 'skipped';
  const { intent, payload } = found;
  if (intent.phase === 'VETOED') return 'skipped';
  const vetoed = await runtime.erasures.saveIntent(tx, {
    ...fields(intent),
    phase: 'VETOED',
    decidedAt: dateOf(payload.decided_at, name),
  });
  await audit(runtime, tx, name, 'engagement.erasure.vetoed', vetoed, intent.phase);
  return 'applied';
}

export function createErasureConsumers(runtime: EngagementRuntime): readonly EventConsumer[] {
  const consumer = (
    name: string,
    eventType: string,
    handle: (r: EngagementRuntime, tx: Transaction, e: EventEnvelope) => Promise<ConsumerEffect>,
  ) =>
    defineEventConsumer({
      name,
      eventType,
      versions: [1],
      handle: (tx, e) => handle(runtime, tx, e),
    });
  return Object.freeze([
    consumer(ERASURE_CONSUMERS.deletionDue, CONSUMED_EVENT_TYPES.USER_DELETION_DUE, onDeletionDue),
    consumer(
      ERASURE_CONSUMERS.erasureRequested,
      CONSUMED_EVENT_TYPES.ACCOUNT_ERASURE_REQUESTED,
      onErasureRequested,
    ),
    consumer(
      ERASURE_CONSUMERS.cleared,
      CONSUMED_EVENT_TYPES.TRUST_RISK_DELETION_CLEARED,
      onCleared,
    ),
    consumer(ERASURE_CONSUMERS.vetoed, CONSUMED_EVENT_TYPES.TRUST_RISK_DELETION_VETOED, onVetoed),
  ]);
}

export interface ErasurePassResult {
  readonly erased: number;
  readonly retained: number;
  /** Review M-3: DELETED tombstones whose user had a row again, which the re-sweep removed. */
  readonly swept: number;
}

/**
 * Review M-3: how long after an erasure the pass keeps re-sweeping its user. A consumer that writes
 * a person's row skips once the erasure is cleared or done, but a delivery that was already running
 * can commit after the pass; no delivery can arrive later than the platform's consumer redelivery
 * horizon, which is the window of the consumer-dedupe-marker class (FD-14 statement 8: 30 days),
 * read from the retention registry rather than written here (the Identity export cleanup's
 * `EXPORT_CLEANUP_RESWEEP_MS` reads the same horizon).
 */
export function resweepHorizonMs(): number {
  const window = activeRetentionClass(CONSUMER_MARKER_CLASS_ID).window;
  const { years, days } = windowParams(window);
  return (years * 366 + days) * 86_400_000; // a year read at its longest
}
const CONSUMER_MARKER_CLASS_ID = 'consumer-dedupe-marker';

/**
 * Phase 3 (ADR-0017): for each tombstone CLEARED and past its window (oldest window first, at most
 * `batchSize`), in a transaction of its own: lock and re-read it (a veto that arrived since wins),
 * delete the user's records and mark it DELETED. A tombstone that cannot be erased is rolled back and
 * retained (counted, never completed). Exposed on the worker object and not scheduled (D-12): the
 * runbook's step 2 composes it with the Trust & Risk side.
 */
export async function runErasureHardDeletePass(
  runtime: EngagementRuntime,
  database: { transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> },
  options: { readonly batchSize: number },
): Promise<ErasurePassResult> {
  if (
    !Number.isSafeInteger(options.batchSize) ||
    options.batchSize < 1 ||
    options.batchSize > 500
  ) {
    throw new TypeError('runErasureHardDeletePass: batchSize must be an integer from 1 to 500');
  }
  const asOf = runtime.clock();
  const due = await database.transaction((tx) =>
    runtime.erasures.listErasable(tx, asOf, options.batchSize),
  );
  let erased = 0;
  let retained = 0;
  for (const candidate of due) {
    try {
      const done = await database.transaction(async (tx) => {
        const intent = await runtime.erasures.lockIntent(tx, candidate.id);
        if (
          intent?.phase !== 'CLEARED' ||
          intent.erasableFrom === null ||
          intent.erasableFrom.getTime() > asOf.getTime()
        ) {
          return false;
        }
        const counts = await runtime.erasures.deleteUserRecords(tx, intent.userId);
        const deleted = await runtime.erasures.saveIntent(tx, {
          ...fields(intent),
          phase: 'DELETED',
          deletedAt: runtime.clock(),
        });
        await runtime.audit(tx, {
          actor: { type: 'system', id: actorIdOf(runtime, ERASURE_HARD_DELETE_ACTOR) },
          action: 'engagement.erasure.deleted',
          resource: { type: 'erasure_intent', id: deleted.id },
          before: { phase: intent.phase },
          after: {
            phase: deleted.phase,
            notifications: counts.notifications,
            delivery_attempts: counts.attempts,
            preferences: counts.preferences,
            review_requests: counts.reviews,
            promotional_sends: counts.promotionalSends,
            marketing_opt_out_requests: counts.marketingOptOutRequests,
            // FIX-ENG-008 D-10: counts only, never whose
            // FIX-ENG-008: one count of both tables, so the row that outlives the erasure says
            // neither how many joined through a person's link nor that a person joined through one
            referral_records: counts.referrals + counts.referralAttributions,
          },
        });
        return true;
      });
      if (done) erased += 1;
      else retained += 1;
    } catch (error) {
      retained += 1;
      try {
        runtime.logger.warn('engagement erasure retained', {
          error_class: error instanceof Error ? error.name : 'unknown',
        });
      } catch {
        // telemetry never fails the pass
      }
    }
  }
  // review M-3: a row that slipped in after an erasure (a delivery in flight) is removed; the guard
  // admits the delete because the tombstone is DELETED
  let swept = 0;
  const since = new Date(asOf.getTime() - resweepHorizonMs());
  const recent = await database.transaction((tx) =>
    runtime.erasures.listRecentlyErased(tx, since, options.batchSize),
  );
  for (const intent of recent) {
    try {
      const counts = await database.transaction((tx) =>
        runtime.erasures.deleteUserRecords(tx, intent.userId),
      );
      if (
        counts.notifications +
          counts.attempts +
          counts.preferences +
          counts.reviews +
          counts.promotionalSends +
          counts.marketingOptOutRequests +
          counts.referrals +
          counts.referralAttributions >
        0
      ) {
        swept += 1;
      }
    } catch (error) {
      retained += 1;
      try {
        runtime.logger.warn('engagement erasure re-sweep failed', {
          error_class: error instanceof Error ? error.name : 'unknown',
        });
      } catch {
        // telemetry never fails the pass
      }
    }
  }
  return Object.freeze({ erased, retained, swept });
}
