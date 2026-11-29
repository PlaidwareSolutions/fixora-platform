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
import { derivedOperationId, systemActorOf } from './job-runtime.js';
import { type FulfillmentRuntime, auditActor } from './runtime.js';

/**
 * The Marketplace Fulfillment participant in the ADR-0017 account-deletion run (G-FUL-DEL-1, reporting
 * half; plan `docs/implementation/G-FUL-DEL-1-plan.md`; the report shape is G-SVC-DEL-1 plan section
 * 2, shared with Service Execution and Operations). Fulfillment keeps every request, offer,
 * assignment and appointment record under the OD-FUL-RET-01 deferral, so an account erasure removes
 * nothing here; this consumer makes the run say so.
 *
 * On `ACCOUNT_ERASURE_REQUESTED` (the account's own intent, one event per intent and generation) it
 * writes exactly one audit row, `account-erasure.held`, on the user, whose summary lists every table
 * the retention registry gives to this package, each under its class: `HELD` with the registry's
 * `blocked_by` for a deferred class, `EXPIRES` with the registry's window for an active one. The
 * values are copied from the registry and never named here, so no period is decided by this code.
 * It erases nothing, reads and writes no `fulfillment` row and publishes no event. The report lists
 * tables, never content, and never says whether this person has rows in any of them.
 *
 * One report per `intent_id`, `generation` and domain: the router's marker refuses a redelivery of the
 * event before this handler runs, and a second marker in the same transaction, under
 * `marketplace-fulfillment.erasure-held-report.intent` and keyed by a name-based id of the intent and
 * generation, refuses a second report for the same pair under another event id. Both markers are
 * `platform.idempotency_records` rows that expire with the `consumer-dedupe-marker` class (30 days).
 */

export const ERASURE_HELD_REPORT_CONSUMER = 'marketplace-fulfillment.erasure-held-report';

/** The marker namespace of the second claim, on the intent and generation. */
export const ERASURE_HELD_REPORT_INTENT_CLAIM = `${ERASURE_HELD_REPORT_CONSUMER}.intent`;

/** The audit action every participant's held report uses (G-SVC-DEL-1 plan section 2). */
export const ACCOUNT_ERASURE_HELD_ACTION = 'account-erasure.held';

/** The version tag of the report summary (G-SVC-DEL-1 plan section 2). */
export const ACCOUNT_ERASURE_HELD_REPORT = 'account-erasure-held.v1';

/** The `domain` of this participant's report, the domain's own name. */
export const FULFILLMENT_REPORT_DOMAIN = 'marketplace-fulfillment';

/** The package that owns the Marketplace Fulfillment retention classes in the registry. */
export const FULFILLMENT_REGISTRY_OWNER = '@fixora/domain-marketplace-fulfillment';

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
 * Every Marketplace Fulfillment table of `registry`, in registry order, under its class. Pure. The
 * list is the registry's, never a literal: a table gets a class before it ships, so it is reported
 * from then.
 */
export function fulfillmentHeldTables(
  registry: RetentionRegistry = RETENTION_CLASSES,
): readonly HeldReportTable[] {
  const tables = registry
    .filter((entry) => entry.owner === FULFILLMENT_REGISTRY_OWNER)
    .map(tableOf);
  // a report must never state that nothing is held: an empty list is a broken registry
  if (tables.length === 0) {
    throw new TypeError(
      `${ERASURE_HELD_REPORT_CONSUMER}: the registry holds no Marketplace Fulfillment class`,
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

/** The report summary of the shared shape: identifiers, class ids and registry values only. */
export function heldReportSummary(
  facts: ErasureRequestFacts,
  tables: readonly HeldReportTable[] = fulfillmentHeldTables(),
): JsonValue {
  return Object.freeze({
    report: ACCOUNT_ERASURE_HELD_REPORT,
    domain: FULFILLMENT_REPORT_DOMAIN,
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
  runtime: FulfillmentRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const facts = erasureRequestFactsOf(event);
  const tables = fulfillmentHeldTables();
  const actor = systemActorOf(runtime, ERASURE_HELD_REPORT_CONSUMER);
  const claimed = await consumeOnce(
    tx,
    { consumer: ERASURE_HELD_REPORT_INTENT_CLAIM, event: { event_id: intentClaimKey(facts) } },
    (inner) =>
      runtime.audit(inner, {
        actor: auditActor(actor),
        action: ACCOUNT_ERASURE_HELD_ACTION,
        resource: { type: 'user', id: facts.userId },
        after: heldReportSummary(facts, tables),
      }),
  );
  const outcome = claimed.outcome === 'applied' ? 'applied' : 'skipped';
  try {
    runtime.logger.info('fulfillment tables held under their retention classes', {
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
