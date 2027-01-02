import { createHash } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import type { SystemActorRegistry } from '@fixora/platform-events';
import {
  type ConsumerEffect,
  type EventConsumer,
  defineEventConsumer,
} from '@fixora/platform-idempotency';

import type { OpsCase, OpsCaseSignalEffect } from '../../domain/aggregates/model.js';
import { caseSubjectReference } from '../../domain/state-machines/invariants.js';
import { isDate, isUuid } from '../../domain/value-objects/checks.js';
import { openCase, publishCaseCreated } from './case-commands.js';
import { CASE_SIGNALS, type SignalDefinition } from './case-signals.js';
import { type OperationsRuntime, type SystemActor, auditCase, observed } from './runtime.js';

/**
 * The Operations case intake (FIX-OPS-004 Part A1, plan D-2, D-5 to D-7, D-9, D-10, D-14; OD-W8-14 A).
 * One consumer per failure signal of `case-signals.ts`. The worker's router runs each under
 * `consumeOnce` (one marker per consumer and event) in a transaction of its own, continued from the
 * event's correlation. Inside it the intake:
 *
 *  1. reads the subject from the validated payload, or answers `skipped` when the signal needs no
 *     person (nothing is written);
 *  2. takes the subject lock of the kind (the lock CreateOpsCase takes), so a staff create and a
 *     second signal for the same subject wait;
 *  3. answers `skipped` when this event is already recorded on a case of the kind about the subject
 *     (inner idempotency: an expired marker or a republished envelope writes nothing);
 *  4. links the signal to the working case of the kind about the subject (any state but `RESOLVED`
 *     and `CLOSED`), or opens a new case `OPEN` in the kind's queue with the signal as its first
 *     record and then `OPS_CASE_CREATED` at the version the case commits with (D-16). No case moves,
 *     no person is assigned and no case is reopened. The decision reads the cases as they are now,
 *     never the signal's `occurred_at` (D-5): a signal older than a case's resolution, delivered
 *     after it, opens a new case like any later one.
 *
 * A link compares and bumps the case version; when a concurrent staff command moved it
 * (`VERSION_CONFLICT`) the intake reloads and retries once, and a second conflict fails the delivery
 * for redelivery. A unique violation is never caught. Nothing of another schema is read; the audit
 * row and the log never carry the subject id.
 */

/** The fixed name-space of the case ids the intake mints (RFC 4122 version 5); never changed. */
const CASE_ID_NAMESPACE = '5b0e7c2a-91d4-4f3e-8a6b-0d2c4e6f8a13';

function uuidV5(namespace: string, name: string): string {
  const bytes = createHash('sha1')
    .update(Buffer.from(namespace.replaceAll('-', ''), 'hex'))
    .update(name, 'utf8')
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** The id of a case a signal opens: a pure function of the consumer and the event, so a replay names the same case. */
export function intakeCaseId(consumer: string, eventId: string): string {
  return uuidV5(CASE_ID_NAMESPACE, `${consumer}:${eventId.toLowerCase()}`);
}

export interface CaseIntakeRuntime {
  readonly operations: OperationsRuntime;
  readonly systemActors: SystemActorRegistry;
}

function systemActorOf(registry: SystemActorRegistry, key: string): SystemActor {
  const entry = registry.entries.find((candidate) => candidate.key === key);
  if (entry === undefined) throw new TypeError(`${key}: no registered system actor`);
  return Object.freeze({ type: 'system', actorId: entry.actor_id });
}

function occurredAtOf(consumer: string, event: EventEnvelope): Date {
  const at = new Date(event.occurred_at);
  if (!isDate(at)) throw new TypeError(`${consumer}: occurred_at is not a time`);
  return at;
}

const isVersionConflict = (error: unknown): boolean =>
  isAppError(error) && error.code === VERSION_CONFLICT.code;

/** The outcome of one signal, for the consumer's effect and the tests. */
export type IntakeOutcome =
  | { readonly effect: 'skipped'; readonly reason: 'NO_PERSON_NEEDED' | 'ALREADY_RECORDED' }
  | {
      readonly effect: 'applied';
      readonly signal: OpsCaseSignalEffect;
      readonly caseId: string;
    };

/** Records the signal on `target` at the version read and audits it (D-6, D-14). */
async function recordAndAudit(
  runtime: OperationsRuntime,
  tx: Transaction,
  actor: SystemActor,
  target: OpsCase,
  signal: {
    readonly eventId: string;
    readonly eventType: string;
    readonly occurredAt: Date;
  },
  effect: OpsCaseSignalEffect,
): Promise<void> {
  const written = await runtime.cases.recordSignal(tx, target.id, target.version, {
    eventId: signal.eventId,
    eventType: signal.eventType,
    effect,
    occurredAt: signal.occurredAt,
    receivedAt: runtime.clock(),
  });
  await auditCase(runtime, tx, {
    actor,
    action: 'operations.case.signal-recorded',
    caseId: target.id,
    before: { state: target.state, version: target.version },
    after: {
      state: target.state,
      version: written.caseVersion,
      case_kind: target.caseKind,
      ops_queue_id: target.opsQueueId,
      signal_id: written.record.id,
      event_type: signal.eventType,
      effect,
    },
  });
}

/** Opens or links one case for one signal (steps 1 to 4 above). */
export async function intakeSignal(
  intake: CaseIntakeRuntime,
  tx: Transaction,
  definition: SignalDefinition,
  event: EventEnvelope,
): Promise<IntakeOutcome> {
  const runtime = intake.operations;
  const name = definition.consumer;
  const found = definition.subjectOf(event.payload);
  if (found === undefined) return Object.freeze({ effect: 'skipped', reason: 'NO_PERSON_NEEDED' });
  const eventId = typeof event.event_id === 'string' ? event.event_id.toLowerCase() : undefined;
  if (!isUuid(eventId)) throw new TypeError(`${name}: event_id is not a uuid`);
  const occurredAt = occurredAtOf(name, event);
  const actor = systemActorOf(intake.systemActors, name);
  // invariant 1: the subject is one of the kind's record kinds, by reference
  const { entry, subjectType, subjectId } = caseSubjectReference(
    definition.caseKind,
    found.subjectType,
    found.subjectId,
  );
  // a dot, not a colon: the counter refuses a label value with a colon
  return observed(runtime, `CaseIntake.${name}`, { type: 'OpsCase', id: undefined }, async () => {
    await runtime.cases.lockCaseSubject(tx, entry.kind, subjectType, subjectId);
    if (await runtime.cases.hasSignal(tx, eventId, entry.kind, subjectType, subjectId)) {
      return Object.freeze({ effect: 'skipped' as const, reason: 'ALREADY_RECORDED' as const });
    }
    const signal = { eventId, eventType: event.event_type, occurredAt };
    // D-9 (FIX-OPS-001 hand-off): a concurrent command moved the case; reload and retry once
    for (let attempt = 1; ; attempt += 1) {
      const working = await runtime.cases.findWorkingCase(tx, entry.kind, subjectType, subjectId);
      if (working === undefined) {
        const created = await openCase(runtime, tx, {
          actor,
          id: intakeCaseId(name, eventId),
          entry,
          subjectType,
          subjectId,
        });
        await recordAndAudit(runtime, tx, actor, created, signal, 'OPENED');
        // D-16: the event carries the case as it commits, after its first signal record
        const recorded = await runtime.cases.loadCase(tx, created.id);
        if (recorded === undefined)
          throw new Error('the case intake cannot read the case it wrote');
        await publishCaseCreated(runtime, tx, recorded, actor);
        return Object.freeze({
          effect: 'applied' as const,
          signal: 'OPENED' as const,
          caseId: created.id,
        });
      }
      try {
        await recordAndAudit(runtime, tx, actor, working, signal, 'LINKED');
      } catch (error) {
        if (attempt < 2 && isVersionConflict(error)) continue;
        throw error;
      }
      return Object.freeze({
        effect: 'applied' as const,
        signal: 'LINKED' as const,
        caseId: working.id,
      });
    }
  });
}

/** The case intake consumers, one per signal of `CASE_SIGNALS`. */
export function createCaseIntakeConsumers(intake: CaseIntakeRuntime): readonly EventConsumer[] {
  for (const definition of CASE_SIGNALS) systemActorOf(intake.systemActors, definition.consumer);
  return Object.freeze(
    CASE_SIGNALS.map((definition) =>
      defineEventConsumer({
        name: definition.consumer,
        eventType: definition.eventType,
        versions: definition.versions,
        handle: async (tx, event): Promise<ConsumerEffect> =>
          (await intakeSignal(intake, tx, definition, event)).effect,
      }),
    ),
  );
}
