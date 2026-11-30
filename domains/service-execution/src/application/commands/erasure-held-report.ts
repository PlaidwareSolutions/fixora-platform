import type { EventEnvelope } from '@fixora/event-types';
import type { JsonValue, Transaction } from '@fixora/platform-database';
import { type ConsumerEffect, consumeOnce } from '@fixora/platform-idempotency';
import {
  RETENTION_CLASSES,
  type RetentionClass,
  type RetentionRegistry,
  type RetentionWindow,
} from '@fixora/platform-retention';
import { isRecord } from '@fixora/shared-types';

import { isUuid } from '../../domain/value-objects/checks.js';
import { derivedOperationId } from '../../domain/value-objects/operation-ids.js';
import { type ServiceRuntime, auditActorOf, systemActorOf } from './runtime.js';

/**
 * The Service Execution participant in the ADR-0017 account-deletion run (G-SVC-DEL-1; founder round
 * 31; plan `docs/implementation/G-SVC-DEL-1-plan.md` section 2, the report shape shared with the
 * Operations participant of G-OPS-001-1). Service Execution keeps every work-order record under the
 * OD-W5-11 deferral, so an account erasure removes nothing here; this consumer makes the run say so.
 *
 * On `ACCOUNT_ERASURE_REQUESTED` (the account's own intent, one event per intent and generation) it
 * writes exactly one audit row, `account-erasure.held`, on the user, whose summary lists every table
 * the retention registry gives to this package, each held under its class: `HELD` with the registry's
 * `blocked_by` for a deferred class, `EXPIRES` with the registry's window for an active one. The
 * values are copied from the registry and never named here, so no period is decided by this code.
 * It erases nothing, reads and writes no `service` row and publishes no event. The report lists
 * tables, never content: some of them hold free text that can name a person
 * (`service.customer_concerns`, the technician's finding text), which no report by table describes.
 *
 * One report per `intent_id`, `generation` and domain (plan section 1 item 4): the router's marker
 * refuses a redelivery of the event before this handler runs, and a second marker in the same
 * transaction, under `service-execution.erasure-held-report.intent` and keyed by a name-based id of
 * the intent and generation, refuses a second report for the same pair under another event id. Both
 * markers are `platform.idempotency_records` rows that expire with the `consumer-dedupe-marker` class
 * (30 days).
 */

export const ERASURE_HELD_REPORT_CONSUMER = 'service-execution.erasure-held-report';

/** The marker namespace of the second claim, on the intent and generation (plan section 1 item 4). */
export const ERASURE_HELD_REPORT_INTENT_CLAIM = `${ERASURE_HELD_REPORT_CONSUMER}.intent`;

/** The audit action every participant's held report uses (plan section 2). */
export const ACCOUNT_ERASURE_HELD_ACTION = 'account-erasure.held';

/** The version tag of the report summary (plan section 2). */
export const ACCOUNT_ERASURE_HELD_REPORT = 'account-erasure-held.v1';

/** The `domain` of this participant's report, the domain's own name. */
export const SERVICE_REPORT_DOMAIN = 'service-execution';

/** The package that owns the Service Execution retention classes in the registry. */
export const SERVICE_REGISTRY_OWNER = '@fixora/domain-service-execution';

export type HeldReportTable =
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

const tableOf = (entry: RetentionClass): HeldReportTable =>
  entry.status === 'deferred'
    ? Object.freeze({
        table: entry.table,
        retention_class: entry.id,
        disposition: 'HELD' as const,
        blocked_by: entry.blockedBy,
      })
    : Object.freeze({
        table: entry.table,
        retention_class: entry.id,
        disposition: 'EXPIRES' as const,
        window: entry.window,
      });

/**
 * Every Service Execution table of `registry`, in registry order, held under its class. Pure. The list is
 * the registry's, never a literal: a table gets a class before it ships, so it is reported from then.
 */
export function serviceHeldTables(
  registry: RetentionRegistry = RETENTION_CLASSES,
): readonly HeldReportTable[] {
  const tables = registry.filter((entry) => entry.owner === SERVICE_REGISTRY_OWNER).map(tableOf);
  // a report must never state that nothing is held: an empty list is a broken registry
  if (tables.length === 0) {
    throw new TypeError(
      `${ERASURE_HELD_REPORT_CONSUMER}: the registry holds no Service Execution class`,
    );
  }
  return Object.freeze(tables);
}

export interface ErasureRequestFacts {
  readonly intentId: string;
  readonly generation: number;
  readonly userId: string;
}

/** The facts of an `ACCOUNT_ERASURE_REQUESTED` v1 payload; a malformed one is a `TypeError`. */
export function erasureRequestFactsOf(event: EventEnvelope): ErasureRequestFacts {
  const name = ERASURE_HELD_REPORT_CONSUMER;
  const payload: unknown = event.payload;
  if (!isRecord(payload)) throw new TypeError(`${name}: the payload is not an object`);
  const lower = (value: unknown): unknown =>
    typeof value === 'string' ? value.toLowerCase() : value;
  const intentId = lower(payload.intent_id);
  const userId = lower(payload.user_id);
  const generation = payload.generation;
  if (!isUuid(intentId)) throw new TypeError(`${name}: intent_id is not a uuid`);
  if (!isUuid(userId)) throw new TypeError(`${name}: user_id is not a uuid`);
  if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1) {
    throw new TypeError(`${name}: generation is not a positive integer`);
  }
  return Object.freeze({ intentId, generation, userId });
}

/** The report summary of plan section 2: identifiers, class ids and registry values only. */
export function heldReportSummary(
  facts: ErasureRequestFacts,
  tables: readonly HeldReportTable[] = serviceHeldTables(),
): JsonValue {
  return Object.freeze({
    report: ACCOUNT_ERASURE_HELD_REPORT,
    domain: SERVICE_REPORT_DOMAIN,
    intent_id: facts.intentId,
    generation: facts.generation,
    erased: 0,
    tables: tables.map((t): JsonValue =>
      t.disposition === 'HELD'
        ? { ...t }
        : { ...t, window: { ...t.window } as Readonly<Record<string, number>> },
    ),
  });
}

/** The key of the second claim: a name-based id of the intent and its generation. */
export const intentClaimKey = (facts: ErasureRequestFacts): string =>
  derivedOperationId(ERASURE_HELD_REPORT_INTENT_CLAIM, facts.intentId, String(facts.generation));

/** `ACCOUNT_ERASURE_REQUESTED` -> one `account-erasure.held` audit row, nothing else. */
export async function onAccountErasureRequested(
  runtime: ServiceRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const facts = erasureRequestFactsOf(event);
  const tables = serviceHeldTables();
  const actor = systemActorOf(runtime, ERASURE_HELD_REPORT_CONSUMER);
  const claimed = await consumeOnce(
    tx,
    { consumer: ERASURE_HELD_REPORT_INTENT_CLAIM, event: { event_id: intentClaimKey(facts) } },
    (inner) =>
      runtime.audit(inner, {
        actor: auditActorOf(actor),
        action: ACCOUNT_ERASURE_HELD_ACTION,
        resource: { type: 'user', id: facts.userId },
        after: heldReportSummary(facts, tables),
      }),
  );
  const outcome = claimed.outcome === 'applied' ? 'applied' : 'skipped';
  try {
    runtime.logger.info('service tables held under their retention classes', {
      consumer: ERASURE_HELD_REPORT_CONSUMER,
      outcome,
      held: tables.filter((t) => t.disposition === 'HELD').length,
      expiring: tables.filter((t) => t.disposition === 'EXPIRES').length,
    });
  } catch {
    // telemetry never fails the work
  }
  return outcome;
}
