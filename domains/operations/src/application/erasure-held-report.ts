import { createHash } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import type { AuditEventInput } from '@fixora/platform-audit';
import type { JsonValue, Transaction } from '@fixora/platform-database';
import type { SystemActorRegistry } from '@fixora/platform-events';
import {
  type ConsumerEffect,
  type EventConsumer,
  consumeOnce,
  defineEventConsumer,
} from '@fixora/platform-idempotency';
import type { RetentionRegistry, RetentionWindow } from '@fixora/platform-retention';
import { isRecord } from '@fixora/shared-types';

import { CONSUMED_EVENT_TYPES } from '../contracts/events.js';
import { isUuid, isVersionNumber } from '../domain/value-objects/checks.js';

/**
 * The Operations held report in the ADR-0017 account-deletion run (G-OPS-001-1, reporting half;
 * founder round 31; the shared shape of G-SVC-DEL-1 plan section 2). Operations follows the
 * account's own intent: one consumer of `ACCOUNT_ERASURE_REQUESTED` v1 writes, per account intent
 * and generation, exactly one audit row that names every Operations table, its retention class and
 * whether the class holds the table (deferred) or expires it (active). Nothing is erased, no
 * `operations` row is read or written, no event is published and no retention period is named: the
 * report copies only what the retention registry states. The erasure half stays open (G-OPS-001-1)
 * and blocks real customers.
 */

export const OPERATIONS_HELD_REPORT_CONSUMER = 'operations.erasure-held-report';
/** The second claim, on the account intent and generation (plan R-4): a republished envelope writes nothing. */
export const OPERATIONS_HELD_REPORT_INTENT_CLAIM = 'operations.erasure-held-report.intent';
/** The audit action every participant's held report uses (the shared shape). */
export const ACCOUNT_ERASURE_HELD_ACTION = 'account-erasure.held';
export const ACCOUNT_ERASURE_HELD_REPORT = 'account-erasure-held.v1';
export const OPERATIONS_REPORT_DOMAIN = 'operations';
export const OPERATIONS_OWNER_PACKAGE = '@fixora/domain-operations';

/** The fixed name-space of the intent claim keys (RFC 4122 version 5); never changed. */
const INTENT_CLAIM_NAMESPACE = 'c6a1f0e2-5b37-4d8e-9f41-2a7c8e03b9d5';

export type HeldTable =
  | {
      readonly table: string;
      readonly retention_class: string;
      readonly disposition: 'HELD';
      readonly blocked_by: string;
    }
  | {
      readonly table: string;
      readonly retention_class: string;
      readonly disposition: 'EXPIRES';
      readonly window: RetentionWindow;
    };

export interface HeldReport {
  readonly report: typeof ACCOUNT_ERASURE_HELD_REPORT;
  readonly domain: typeof OPERATIONS_REPORT_DOMAIN;
  readonly intent_id: string;
  readonly generation: number;
  readonly erased: 0;
  readonly tables: readonly HeldTable[];
}

export interface HeldReportRequest {
  readonly intentId: string;
  readonly generation: number;
  readonly userId: string;
}

const lower = (value: unknown): unknown =>
  typeof value === 'string' ? value.toLowerCase() : value;

/** The fields of an `ACCOUNT_ERASURE_REQUESTED` v1 payload this report needs, or a `TypeError`. */
export function heldReportRequestOf(payload: unknown): HeldReportRequest {
  const name = OPERATIONS_HELD_REPORT_CONSUMER;
  if (!isRecord(payload)) throw new TypeError(`${name}: the payload is not an object`);
  const intentId = lower(payload.intent_id);
  const userId = lower(payload.user_id);
  if (!isUuid(intentId)) throw new TypeError(`${name}: intent_id is not a uuid`);
  if (!isUuid(userId)) throw new TypeError(`${name}: user_id is not a uuid`);
  if (!isVersionNumber(payload.generation)) {
    throw new TypeError(`${name}: the generation is invalid`);
  }
  return Object.freeze({ intentId, generation: payload.generation, userId });
}

/**
 * The report of one intent and generation, built from the registry at run time: every class owned
 * by this package, in registry order. A deferred class is `HELD` with its `blockedBy` verbatim; an
 * active class is `EXPIRES` with its `window` verbatim. No value the registry does not hold is
 * written. An empty owner set is a `TypeError` (plan R-6): a report never states that nothing is held.
 */
export function operationsHeldReport(
  registry: RetentionRegistry,
  request: Pick<HeldReportRequest, 'intentId' | 'generation'>,
): HeldReport {
  const tables = registry
    .filter((entry) => entry.owner === OPERATIONS_OWNER_PACKAGE)
    .map(
      (entry): HeldTable =>
        entry.status === 'deferred'
          ? Object.freeze({
              table: entry.table,
              retention_class: entry.id,
              disposition: 'HELD',
              blocked_by: entry.blockedBy,
            })
          : Object.freeze({
              table: entry.table,
              retention_class: entry.id,
              disposition: 'EXPIRES',
              window: Object.freeze({ ...entry.window }),
            }),
    );
  if (tables.length === 0) {
    throw new TypeError(
      `${OPERATIONS_HELD_REPORT_CONSUMER}: the retention registry holds no class of ${OPERATIONS_OWNER_PACKAGE}`,
    );
  }
  return Object.freeze({
    report: ACCOUNT_ERASURE_HELD_REPORT,
    domain: OPERATIONS_REPORT_DOMAIN,
    intent_id: request.intentId,
    generation: request.generation,
    erased: 0,
    tables: Object.freeze(tables),
  });
}

/** An RFC 4122 version 5 uuid of `name` in `namespace`: a pure function of the two. */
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

/** The key of the intent claim: one per account intent and generation (the domain is the claim's namespace). */
export function intentClaimKey(intentId: string, generation: number): string {
  return uuidV5(INTENT_CLAIM_NAMESPACE, `${intentId}:${String(generation)}`);
}

export interface OperationsConsumerRuntime {
  /** Writes one audit row in the caller's transaction (`recordAuditEvent` in the composition). */
  readonly audit: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
  readonly systemActors: SystemActorRegistry;
  readonly retention: RetentionRegistry;
}

function actorIdOf(registry: SystemActorRegistry, key: string): string {
  const entry = registry.entries.find((candidate) => candidate.key === key);
  if (entry === undefined) throw new TypeError(`${key}: no registered system actor`);
  return entry.actor_id;
}

async function onErasureRequested(
  runtime: OperationsConsumerRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const request = heldReportRequestOf(event.payload);
  const report = operationsHeldReport(runtime.retention, request);
  const actorId = actorIdOf(runtime.systemActors, OPERATIONS_HELD_REPORT_CONSUMER);
  const claimed = await consumeOnce(
    tx,
    {
      consumer: OPERATIONS_HELD_REPORT_INTENT_CLAIM,
      event: { event_id: intentClaimKey(request.intentId, request.generation) },
    },
    (claimTx) =>
      runtime.audit(claimTx, {
        actor: { type: 'system', id: actorId },
        action: ACCOUNT_ERASURE_HELD_ACTION,
        resource: { type: 'user', id: request.userId },
        after: report as unknown as JsonValue,
      }),
  );
  return claimed.outcome === 'applied' ? 'applied' : 'skipped';
}

/** The Operations event consumers: today the held report alone. */
export function createOperationsConsumers(
  runtime: OperationsConsumerRuntime,
): readonly EventConsumer[] {
  return Object.freeze([
    defineEventConsumer({
      name: OPERATIONS_HELD_REPORT_CONSUMER,
      eventType: CONSUMED_EVENT_TYPES.ACCOUNT_ERASURE_REQUESTED,
      versions: [1],
      handle: (tx, event) => onErasureRequested(runtime, tx, event),
    }),
  ]);
}
