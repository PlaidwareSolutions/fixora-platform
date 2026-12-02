import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import type { ConsumerEffect, EventConsumer } from '@fixora/platform-idempotency';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import type { ErasureIntent } from '../../domain/aggregates/model.js';
import { INTELLIGENCE_ERASURE_OUT_OF_ORDER } from '../../domain/errors/intelligence-event-errors.js';
import { dateOf, fieldsOf, generationOf, uuidOf } from './event-fields.js';
import { consumerOf } from './evaluation-consumers.js';
import { type IntelligenceRuntime, systemActorOf } from './runtime.js';

/**
 * The ADR-0017 erasure participant of Intelligence (FIX-INT-004 plan D-13; OD-W9-21 A; the
 * FIX-ENG-004 D-12 and FIX-GROW-004 D-7 shape). Each consumer runs inside the platform's
 * `consumeOnce` unit of work with its own registered system actor, and is idempotent by state as
 * well: a redelivery finds nothing to change and writes nothing.
 *
 * `intelligence.deletion-due` records the tombstone of the user, `REQUESTED`;
 * `intelligence.erasure-requested` links it to the account intent and its generation (creating it
 * if that event arrived first) and re-opens a `VETOED` tombstone on a higher generation;
 * `intelligence.deletion-cleared` and `intelligence.deletion-vetoed` store Trust & Risk's answer
 * for the account intent (`source_domain = customer-identity`); a decision for an intent or a
 * generation not yet seen is the retryable `INTELLIGENCE_ERASURE_OUT_OF_ORDER`. Nothing is deleted
 * here: `runErasureHardDeletePass` deletes, for a tombstone cleared and past its window.
 *
 * No log line, audit row or error carries the person's id.
 */

export const ERASURE_CONSUMERS = Object.freeze({
  deletionDue: 'intelligence.deletion-due',
  erasureRequested: 'intelligence.erasure-requested',
  cleared: 'intelligence.deletion-cleared',
  vetoed: 'intelligence.deletion-vetoed',
} as const);

/** The `source_domain` of the account intent in a Trust & Risk decision. */
export const ACCOUNT_SOURCE_DOMAIN = 'customer-identity';

async function auditIntent(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  key: string,
  action: string,
  intent: ErasureIntent,
  before: string | null,
): Promise<void> {
  await runtime.audit(tx, {
    actor: { type: 'system', id: systemActorOf(runtime, key).actorId },
    action,
    resource: { type: 'erasure_intent', id: intent.id },
    ...(before === null ? {} : { before: { phase: before } }),
    after: { phase: intent.phase, generation: intent.generation },
  });
}

export const intentFields = (intent: ErasureIntent) => ({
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

/**
 * A new tombstone, audited. From now on no link or evaluation is written for the person
 * (`requireEvaluationConsent` refuses a tombstoned person); what exists is deleted by the pass once
 * Trust & Risk has cleared it and its window has passed, never here (a hold always wins: ADR-0017).
 */
async function opened(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  name: string,
  intent: ErasureIntent,
): Promise<void> {
  await auditIntent(runtime, tx, name, 'intelligence.erasure.requested', intent, null);
}

/** Phase 1 (`USER_DELETION_DUE`): the tombstone, or the one that already exists. */
async function onDeletionDue(
  runtime: IntelligenceRuntime,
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
  await opened(runtime, tx, name, intent);
  return 'applied';
}

/**
 * Phase 1 (`ACCOUNT_ERASURE_REQUESTED`): link the tombstone to the account intent and generation. A
 * higher generation is a re-open of the account's intent (its hold was released): a VETOED tombstone
 * returns to REQUESTED with a fresh request instant and no window.
 */
async function onErasureRequested(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = ERASURE_CONSUMERS.erasureRequested;
  const { erasures } = runtime;
  const payload = fieldsOf(event, name, ['intent_id', 'generation', 'user_id', 'requested_at']);
  const accountIntentId = uuidOf(payload, 'intent_id', name);
  const userId = uuidOf(payload, 'user_id', name);
  const generation = generationOf(payload.generation, name);
  const requestedAt = runtime.clock();
  const known = await erasures.findIntentByAccountIntent(tx, accountIntentId);
  const { created, intent } =
    known === undefined
      ? await erasures.openIntent(tx, { userId, accountIntentId, generation, requestedAt })
      : { created: false, intent: known };
  if (intent.userId !== userId) {
    throw new TypeError(`${name}: the account intent names another user`);
  }
  if (created) {
    await opened(runtime, tx, name, intent);
    return 'applied';
  }
  if (intent.phase === 'DELETED' || generation < intent.generation) return 'skipped';
  if (intent.accountIntentId === null) {
    // the tombstone of USER_DELETION_DUE: now it knows the account intent it follows
    const linked = await erasures.saveIntent(tx, {
      ...intentFields(intent),
      accountIntentId,
      generation,
    });
    await auditIntent(runtime, tx, name, 'intelligence.erasure.linked', linked, intent.phase);
    return 'applied';
  }
  if (intent.accountIntentId !== accountIntentId) {
    throw new TypeError(`${name}: the user's open tombstone follows another account intent`);
  }
  if (generation === intent.generation) return 'skipped';
  if (intent.phase !== 'VETOED') {
    // a higher generation only follows a veto; anything else is a producer fault for an operator
    throw new AppError(INTELLIGENCE_ERASURE_OUT_OF_ORDER);
  }
  const reopened = await erasures.saveIntent(tx, {
    ...intentFields(intent),
    phase: 'REQUESTED',
    generation,
    requestedAt,
    erasableFrom: null,
    decidedAt: null,
  });
  await auditIntent(runtime, tx, name, 'intelligence.erasure.reopened', reopened, intent.phase);
  return 'applied';
}

/** The tombstone a Trust & Risk decision answers, or why it is skipped or retried. */
async function decided(
  runtime: IntelligenceRuntime,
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
    throw new AppError(INTELLIGENCE_ERASURE_OUT_OF_ORDER);
  }
  if (generation < intent.generation || intent.phase === 'DELETED') return { skip: true };
  return { skip: false, intent, payload };
}

async function onCleared(
  runtime: IntelligenceRuntime,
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
    ...intentFields(intent),
    phase: 'CLEARED',
    erasableFrom: dateOf(payload.window_ends_at, name),
    decidedAt: dateOf(payload.decided_at, name),
  });
  await auditIntent(runtime, tx, name, 'intelligence.erasure.cleared', cleared, intent.phase);
  return 'applied';
}

async function onVetoed(
  runtime: IntelligenceRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = ERASURE_CONSUMERS.vetoed;
  const found = await decided(runtime, tx, event, name, []);
  if (found.skip) return 'skipped';
  const { intent, payload } = found;
  if (intent.phase === 'VETOED') return 'skipped';
  const vetoed = await runtime.erasures.saveIntent(tx, {
    ...intentFields(intent),
    phase: 'VETOED',
    decidedAt: dateOf(payload.decided_at, name),
  });
  await auditIntent(runtime, tx, name, 'intelligence.erasure.vetoed', vetoed, intent.phase);
  return 'applied';
}

/** The four erasure consumers (D-13). */
export function createErasureConsumers(runtime: IntelligenceRuntime): readonly EventConsumer[] {
  const c = ERASURE_CONSUMERS;
  const t = CONSUMED_EVENT_TYPES;
  return Object.freeze([
    consumerOf(runtime, c.deletionDue, t.USER_DELETION_DUE, onDeletionDue),
    consumerOf(runtime, c.erasureRequested, t.ACCOUNT_ERASURE_REQUESTED, onErasureRequested),
    consumerOf(runtime, c.cleared, t.TRUST_RISK_DELETION_CLEARED, onCleared),
    consumerOf(runtime, c.vetoed, t.TRUST_RISK_DELETION_VETOED, onVetoed),
  ]);
}
