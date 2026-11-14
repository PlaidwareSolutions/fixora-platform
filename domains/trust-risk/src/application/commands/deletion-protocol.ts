import type { DiagnosisMediaDeletionRequestedPayloadV1, EventEnvelope } from '@fixora/event-types';
import { AppError } from '@fixora/platform-errors';
import {
  SYSTEM_ACTORS,
  type SystemActorRegistry,
  actorViolation,
  systemActorId,
} from '@fixora/platform-events';
import { type EventConsumer, defineEventConsumer } from '@fixora/platform-idempotency';
import type { Transaction } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { Outbox, OutboxEventInput } from '@fixora/platform-outbox';
import { readVersion } from '@fixora/platform-policy';
import { isRecord } from '@fixora/shared-types';

import { RISK_INPUT_SOURCE_UNAVAILABLE } from '../../domain/errors/risk-errors.js';
import type { RetentionHoldRepository } from '../../domain/aggregates/retention-hold-repository.js';
import { isUuid, subjectReference } from '../../domain/value-objects/identifiers.js';
import {
  type DeletionDecision,
  type DeletionDecisionRepository,
  deletionDecisionRepository,
} from '../../infrastructure/repositories/deletion-decision-repository.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import { retentionHoldRepository } from '../../infrastructure/repositories/retention-hold-repository.js';
import {
  DELETION_VETO_WINDOW_POLICY_NAME,
  deletionVetoWindowPolicy,
} from '../../policies/deletion-veto-window.js';
import { createTrustRiskPolicySource } from '../queries/policy-source.js';

/**
 * The Trust & Risk side of the two-phase deletion protocol (FIX-DIAG-008; ADR-0017 phase 2; lead
 * rulings Q-1 and Q-3): the consumer `trust-risk.deletion-requested` and the sweep
 * `trust-risk.deletion-sweep`.
 *
 * - On a deletion intent the consumer reads the DECIDED `trust-risk.deletion-veto-window` through
 *   Trust & Risk's own policy source (never a literal). No ACTIVE version, a governed placeholder,
 *   an ambiguity or an invalid value throws the retryable `RISK_INPUT_SOURCE_UNAVAILABLE` and writes
 *   nothing: the intent never clears (fail closed, so nothing is deleted before the owner activates a
 *   version, which is how OD-0011-2 stays honoured). It then checks the subject's holds in this
 *   domain's own tables: held records a VETO and publishes `TRUST_RISK_DELETION_VETOED`; not held
 *   records a PENDING decision whose window ends at the intent's requested-at plus the window.
 * - The sweep is the authoritative LATE check: at or after a pending decision's window end it
 *   re-checks the hold and only then publishes `TRUST_RISK_DELETION_CLEARED` (or a veto). A veto
 *   whose hold was released is re-opened (`TRUST_RISK_DELETION_REOPENED`): the owning domain starts
 *   a fresh generation and a fresh window.
 *
 * Nothing here reads or writes a table of the deleting domain; the intent event carries identifiers
 * and closed values only; the hold read is the domain's own repository (no cross-domain call), so a
 * rejection propagates and the runner retries (S6). Every statement runs in the caller's transaction.
 */

export const DELETION_REQUESTED_CONSUMER = 'trust-risk.deletion-requested';
export const DELETION_SWEEP_ACTOR_KEY = 'trust-risk.deletion-sweep';
export const DELETION_REQUESTED_EVENT_TYPE =
  'fixora.diagnosis_ai.diagnosis_media_deletion_requested';
/** FIX-HOME-007: the second deleting domain, Home Intelligence's waitlist intent (ADR-0017). */
export const HOME_DELETION_REQUESTED_CONSUMER = 'trust-risk.home-deletion-requested';
export const HOME_DELETION_REQUESTED_EVENT_TYPE =
  'fixora.home_intelligence.home_waitlist_deletion_requested';

/** FIX-ID-006 Part B: the third deleting domain, Customer & Identity's account erasure intent (ADR-0017). */
export const IDENTITY_DELETION_REQUESTED_CONSUMER = 'trust-risk.identity-deletion-requested';
export const IDENTITY_DELETION_REQUESTED_EVENT_TYPE =
  'fixora.customer_identity.account_erasure_requested';

export const TRUST_RISK_DELETION_VETOED = Object.freeze({
  constant: 'TRUST_RISK_DELETION_VETOED',
  eventType: 'fixora.trust_risk.trust_risk_deletion_vetoed',
  version: 1,
} as const);
export const TRUST_RISK_DELETION_CLEARED = Object.freeze({
  constant: 'TRUST_RISK_DELETION_CLEARED',
  eventType: 'fixora.trust_risk.trust_risk_deletion_cleared',
  version: 1,
} as const);
export const TRUST_RISK_DELETION_REOPENED = Object.freeze({
  constant: 'TRUST_RISK_DELETION_REOPENED',
  eventType: 'fixora.trust_risk.trust_risk_deletion_reopened',
  version: 1,
} as const);

const DECISION_AGGREGATE = 'DeletionDecision';
const TRUST_RISK_PRODUCER = 'trust-risk';
/** The global scope: no geography, no trade. */
const GLOBAL_SCOPE = Object.freeze({ geography: Object.freeze({}) });
const MS_PER_HOUR = 3_600_000;

export interface DeletionDeps {
  readonly outbox: Outbox;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly clock?: () => Date;
  /** Test-only. */
  readonly registry?: SystemActorRegistry;
  readonly decisions?: DeletionDecisionRepository;
  readonly holds?: Pick<RetentionHoldRepository, 'isHeld'>;
}

interface SystemActor {
  readonly type: 'system';
  readonly id: string;
}

function actorOf(deps: DeletionDeps, key: string, supplied: unknown, where: string): SystemActor {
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

/** The decided veto window, in whole hours, and the version row it came from. */
export interface VetoWindow {
  readonly hours: number;
  readonly policyVersionId: string;
}

/**
 * Reads the decided veto window at `at`, or throws `RISK_INPUT_SOURCE_UNAVAILABLE` (retryable,
 * writes nothing). Reads only through Trust & Risk's own policy source and read repository.
 */
export async function readVetoWindow(
  deps: Pick<DeletionDeps, 'logger' | 'telemetry'>,
  tx: Transaction,
  at: Date,
): Promise<VetoWindow> {
  const unavailable = (cause?: unknown): AppError =>
    new AppError(RISK_INPUT_SOURCE_UNAVAILABLE, cause === undefined ? {} : { cause });
  let version;
  try {
    version = await createTrustRiskPolicySource({
      logger: deps.logger,
      telemetry: deps.telemetry,
    })
      .forTransaction(tx)
      .activeVersion(DELETION_VETO_WINDOW_POLICY_NAME, GLOBAL_SCOPE, at);
  } catch (cause) {
    throw unavailable(cause);
  }
  if (version === undefined) throw unavailable();
  const reading = readVersion(version, deletionVetoWindowPolicy);
  if (reading.kind !== 'resolved') throw unavailable();
  const hours: unknown = reading.values.vetoWindowHours;
  if (typeof hours !== 'number' || !Number.isSafeInteger(hours) || hours < 1) throw unavailable();
  const row = await policyVersionReadRepository.findByLabel(
    tx,
    DELETION_VETO_WINDOW_POLICY_NAME,
    reading.version,
  );
  if (row === undefined) throw unavailable();
  return Object.freeze({ hours, policyVersionId: row.id });
}

function decisionEvent(
  identity: { readonly eventType: string; readonly version: number },
  actor: SystemActor,
  decision: DeletionDecision,
  decidedAt: Date,
  extra: Readonly<Record<string, string>> = {},
): OutboxEventInput {
  return Object.freeze({
    event_type: identity.eventType,
    event_version: identity.version,
    producer: TRUST_RISK_PRODUCER,
    aggregate_type: DECISION_AGGREGATE,
    aggregate_id: decision.id,
    occurred_at: decidedAt,
    actor_type: actor.type,
    actor_id: actor.id,
    market_id: null,
    causation_id: null,
    payload: Object.freeze({
      intent_id: decision.intentId,
      generation: decision.generation,
      source_domain: decision.sourceDomain,
      decided_at: decidedAt.toISOString(),
      ...extra,
    }),
  });
}

/** A deletion intent arrived (phase 2, first check). `applied` when a decision was recorded. */
export async function recordDeletionRequest(
  deps: DeletionDeps,
  tx: Transaction,
  input: {
    readonly actor: unknown;
    readonly intentId: string;
    readonly generation: number;
    readonly sourceDomain: string;
    readonly userId: string;
    readonly requestedAt: Date;
    /** The registry key of the calling consumer; the Diagnosis consumer's by default. */
    readonly consumerKey?: string;
  },
): Promise<'applied' | 'skipped'> {
  const actor = actorOf(
    deps,
    input.consumerKey ?? DELETION_REQUESTED_CONSUMER,
    input.actor,
    'recordDeletionRequest',
  );
  if (!isUuid(input.intentId) || !isUuid(input.userId) || !Number.isSafeInteger(input.generation)) {
    throw new TypeError('recordDeletionRequest: the intent, user or generation is invalid');
  }
  const decisions = deps.decisions ?? deletionDecisionRepository;
  const holds = deps.holds ?? retentionHoldRepository;
  const now = (deps.clock ?? (() => new Date()))();
  const window = await readVetoWindow(deps, tx, now);
  const windowEndsAt = new Date(input.requestedAt.getTime() + window.hours * MS_PER_HOUR);
  const held = await holds.isHeld(
    tx,
    subjectReference({ type: 'user', id: input.userId }, 'subject'),
  );
  const recorded = await decisions.record(tx, {
    intentId: input.intentId.toLowerCase(),
    generation: input.generation,
    sourceDomain: input.sourceDomain,
    subjectUserId: input.userId.toLowerCase(),
    requestedAt: input.requestedAt,
    windowEndsAt,
    policyVersionId: window.policyVersionId,
    decision: held ? 'VETOED' : 'PENDING',
    decidedAt: held ? now : null,
  });
  if (recorded === undefined) return 'skipped';
  if (held) {
    await deps.outbox.append(tx, decisionEvent(TRUST_RISK_DELETION_VETOED, actor, recorded, now));
  }
  return 'applied';
}

function createRequestConsumer(
  deps: DeletionDeps,
  consumer: string,
  eventType: string,
): EventConsumer {
  const registry = deps.registry ?? SYSTEM_ACTORS;
  const actor = {
    type: 'system' as const,
    id: systemActorId(consumer, registry),
  };
  return defineEventConsumer({
    name: consumer,
    eventType,
    versions: [1],
    async handle(tx, event: EventEnvelope) {
      const payload: unknown = event.payload;
      if (
        !isRecord(payload) ||
        !isUuid(payload.intent_id) ||
        !isUuid(payload.user_id) ||
        !Number.isSafeInteger(payload.generation) ||
        typeof payload.requested_at !== 'string' ||
        !Number.isFinite(new Date(payload.requested_at).getTime())
      ) {
        throw new TypeError(`${consumer}: the payload is invalid`);
      }
      // the three fields read are common to every deleting domain's intent event
      const typed = payload as unknown as DiagnosisMediaDeletionRequestedPayloadV1;
      return recordDeletionRequest(deps, tx, {
        actor,
        consumerKey: consumer,
        intentId: typed.intent_id,
        generation: typed.generation,
        // the deleting domain is the event's producer, never a payload claim
        sourceDomain: event.metadata.producer,
        userId: typed.user_id,
        requestedAt: new Date(typed.requested_at),
      });
    },
  });
}

export function createDeletionRequestedConsumer(deps: DeletionDeps): EventConsumer {
  return createRequestConsumer(deps, DELETION_REQUESTED_CONSUMER, DELETION_REQUESTED_EVENT_TYPE);
}

/** FIX-HOME-007: the same decision for the Home Intelligence waitlist intent. */
export function createHomeDeletionRequestedConsumer(deps: DeletionDeps): EventConsumer {
  return createRequestConsumer(
    deps,
    HOME_DELETION_REQUESTED_CONSUMER,
    HOME_DELETION_REQUESTED_EVENT_TYPE,
  );
}

/** FIX-ID-006 Part B: the same decision for the Customer & Identity erasure intent. */
export function createIdentityDeletionRequestedConsumer(deps: DeletionDeps): EventConsumer {
  return createRequestConsumer(
    deps,
    IDENTITY_DELETION_REQUESTED_CONSUMER,
    IDENTITY_DELETION_REQUESTED_EVENT_TYPE,
  );
}

export interface DeletionSweepSummary {
  readonly cleared: number;
  readonly vetoed: number;
  readonly reopened: number;
}

/**
 * The sweep (phase 2, the authoritative late check, and the re-open): settles pending decisions
 * whose window ended and re-opens vetoes whose hold was released, at most `batchSize` of each kind.
 * Runs in the caller's transaction as `trust-risk.deletion-sweep`; a failed hold read throws and
 * the whole batch rolls back (nothing is cleared on an unknown answer).
 */
export async function runDeletionSweep(
  deps: DeletionDeps,
  tx: Transaction,
  input: { readonly actor: unknown; readonly asOf: Date; readonly batchSize: number },
): Promise<DeletionSweepSummary> {
  const actor = actorOf(deps, DELETION_SWEEP_ACTOR_KEY, input.actor, 'runDeletionSweep');
  if (!(input.asOf instanceof Date) || !Number.isFinite(input.asOf.getTime())) {
    throw new TypeError('runDeletionSweep: asOf must be a valid Date');
  }
  if (!Number.isSafeInteger(input.batchSize) || input.batchSize < 1) {
    throw new TypeError('runDeletionSweep: batchSize must be a positive integer');
  }
  const decisions = deps.decisions ?? deletionDecisionRepository;
  const holds = deps.holds ?? retentionHoldRepository;
  const isHeld = (decision: DeletionDecision): Promise<boolean> =>
    holds.isHeld(tx, subjectReference({ type: 'user', id: decision.subjectUserId }, 'subject'));
  let cleared = 0;
  let vetoed = 0;
  let reopened = 0;
  for (const decision of await decisions.lockPendingDue(tx, input.asOf, input.batchSize)) {
    if (await isHeld(decision)) {
      const settled = await decisions.settle(tx, {
        id: decision.id,
        from: ['PENDING'],
        to: 'VETOED',
        decidedAt: input.asOf,
      });
      if (settled !== undefined) {
        await deps.outbox.append(
          tx,
          decisionEvent(TRUST_RISK_DELETION_VETOED, actor, settled, input.asOf),
        );
        vetoed += 1;
      }
    } else {
      const settled = await decisions.settle(tx, {
        id: decision.id,
        from: ['PENDING'],
        to: 'CLEARED',
        decidedAt: input.asOf,
      });
      if (settled !== undefined) {
        await deps.outbox.append(
          tx,
          decisionEvent(TRUST_RISK_DELETION_CLEARED, actor, settled, input.asOf, {
            window_ends_at: settled.windowEndsAt.toISOString(),
          }),
        );
        cleared += 1;
      }
    }
  }
  for (const decision of await decisions.lockVetoed(tx, input.batchSize)) {
    if (await isHeld(decision)) continue;
    const settled = await decisions.settle(tx, {
      id: decision.id,
      from: ['VETOED'],
      to: 'REOPENED',
      decidedAt: input.asOf,
    });
    if (settled !== undefined) {
      await deps.outbox.append(
        tx,
        decisionEvent(TRUST_RISK_DELETION_REOPENED, actor, settled, input.asOf),
      );
      reopened += 1;
    }
  }
  return Object.freeze({ cleared, vetoed, reopened });
}
