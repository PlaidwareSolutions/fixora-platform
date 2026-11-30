import { createHash } from 'node:crypto';

import type { AuditEventInput } from '@fixora/platform-audit';
import type { JsonValue, Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { COMMERCE_CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import { isUuid, isVersionNumber } from '../../domain/value-objects/checks.js';
import { COMMERCE_SYSTEM_ACTORS } from './actors.js';
import type { CommerceConsumedEvent, CommerceConsumerEffect } from './consumers.js';

/**
 * The Commerce held report in the ADR-0017 account-deletion run (G-COM-DEL-1, reporting half; plan
 * `docs/implementation/G-COM-DEL-1-plan.md`), in the shape shared with Service Execution
 * (`service-execution.erasure-held-report`, G-SVC-DEL-1 plan section 2) and Operations
 * (`operations.erasure-held-report`), unchanged. On `ACCOUNT_ERASURE_REQUESTED` v1 (the account's own
 * intent) it writes, per account intent and generation, exactly one audit row `account-erasure.held`
 * on the user, naming every table the retention registry gives to this package with its class:
 * `HELD` with the registry's `blocked_by` for a deferred class, `EXPIRES` with the registry's window
 * for an active one. The values are copied from the registry; no period, reason or legal basis is
 * stated here. Nothing is erased, no `commerce` row is read or written, no event is published. The
 * erasure half stays open (G-COM-DEL-1) and blocks real customers.
 *
 * Commerce takes no idempotency, events or retention package dependency (FIX-COM-004 plan D-2): the
 * composition root passes the registry and the intent claim (`consumeOnce` in `fixora-worker`) as
 * ports, and wraps this consumer with `defineEventConsumer`, whose marker refuses a redelivery of the
 * same event before the handler runs. The second marker, under
 * `commerce.erasure-held-report.intent` and keyed by a name-based id of the intent and generation,
 * refuses a second report for the same pair under another event id.
 */

export const COMMERCE_HELD_REPORT_CONSUMER = 'commerce.erasure-held-report';
/** The second claim, on the account intent and generation: a republished envelope writes nothing. */
export const COMMERCE_HELD_REPORT_INTENT_CLAIM = 'commerce.erasure-held-report.intent';
/** The audit action every participant's held report uses (the shared shape). */
export const ACCOUNT_ERASURE_HELD_ACTION = 'account-erasure.held';
export const ACCOUNT_ERASURE_HELD_REPORT = 'account-erasure-held.v1';
export const COMMERCE_REPORT_DOMAIN = 'commerce';
export const COMMERCE_OWNER_PACKAGE = '@fixora/domain-commerce';

/** The fixed name-space of the intent claim keys (RFC 4122 version 5); never changed. */
const INTENT_CLAIM_NAMESPACE = 'a8724848-0ea7-4101-a05a-b64194b71830';

/** A retention window as the registry states it (`RetentionWindow` of `@fixora/platform-retention`). */
export type CommerceRetentionWindow = { readonly days: number } | { readonly years: number };

/** The fields of a retention registry entry this report reads (the registry's own shape, structurally). */
export type CommerceRetentionEntry =
  | {
      readonly id: string;
      readonly owner: string;
      readonly table: string;
      readonly status: 'deferred';
      readonly blockedBy: string;
    }
  | {
      readonly id: string;
      readonly owner: string;
      readonly table: string;
      readonly status: 'active';
      readonly window: CommerceRetentionWindow;
    };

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
      readonly window: CommerceRetentionWindow;
    };

export interface HeldReport {
  readonly report: typeof ACCOUNT_ERASURE_HELD_REPORT;
  readonly domain: typeof COMMERCE_REPORT_DOMAIN;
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
  const name = COMMERCE_HELD_REPORT_CONSUMER;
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
 * written. An empty owner set is a `TypeError`: a report never states that nothing is held.
 */
export function commerceHeldReport(
  registry: readonly CommerceRetentionEntry[],
  request: Pick<HeldReportRequest, 'intentId' | 'generation'>,
): HeldReport {
  const tables = registry
    .filter((entry) => entry.owner === COMMERCE_OWNER_PACKAGE)
    .map((entry): HeldTable =>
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
      `${COMMERCE_HELD_REPORT_CONSUMER}: the retention registry holds no class of ${COMMERCE_OWNER_PACKAGE}`,
    );
  }
  return Object.freeze({
    report: ACCOUNT_ERASURE_HELD_REPORT,
    domain: COMMERCE_REPORT_DOMAIN,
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

/** The key of the intent claim: one per account intent and generation. */
export function intentClaimKey(intentId: string, generation: number): string {
  return uuidV5(INTENT_CLAIM_NAMESPACE, `${intentId}:${String(generation)}`);
}

/**
 * Runs `work` once per (`consumer`, `eventId`) in `tx`: `applied` the first time, `duplicate` after
 * (`consumeOnce` of `@fixora/platform-idempotency`, bound by the composition root).
 */
export type CommerceClaimOnce = (
  tx: Transaction,
  claim: { readonly consumer: string; readonly eventId: string },
  work: (tx: Transaction) => Promise<unknown>,
) => Promise<'applied' | 'duplicate'>;

export interface CommerceHeldReportRuntime {
  /** Writes one audit row in the caller's transaction (Commerce's runtime audit writer). */
  readonly audit: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
  /** The retention registry (`RETENTION_CLASSES` in the composition root). */
  readonly retention: readonly CommerceRetentionEntry[];
  readonly claimOnce: CommerceClaimOnce;
}

/** The structural consumer the composition root wraps with `defineEventConsumer`. */
export interface CommerceHeldReportConsumer {
  readonly name: typeof COMMERCE_HELD_REPORT_CONSUMER;
  readonly eventType: string;
  readonly versions: readonly number[];
  handle(tx: Transaction, event: CommerceConsumedEvent): Promise<CommerceConsumerEffect>;
}

export function createCommerceHeldReportConsumer(
  runtime: CommerceHeldReportRuntime,
): CommerceHeldReportConsumer {
  const actorId = COMMERCE_SYSTEM_ACTORS[COMMERCE_HELD_REPORT_CONSUMER];
  return Object.freeze<CommerceHeldReportConsumer>({
    name: COMMERCE_HELD_REPORT_CONSUMER,
    eventType: COMMERCE_CONSUMED_EVENT_TYPES.ACCOUNT_ERASURE_REQUESTED,
    versions: Object.freeze([1]),
    async handle(tx, event) {
      const request = heldReportRequestOf(isRecord(event) ? event.payload : undefined);
      const report = commerceHeldReport(runtime.retention, request);
      const claimed = await runtime.claimOnce(
        tx,
        {
          consumer: COMMERCE_HELD_REPORT_INTENT_CLAIM,
          eventId: intentClaimKey(request.intentId, request.generation),
        },
        (claimTx) =>
          runtime.audit(claimTx, {
            actor: { type: 'system', id: actorId },
            action: ACCOUNT_ERASURE_HELD_ACTION,
            resource: { type: 'user', id: request.userId },
            after: report as unknown as JsonValue,
          }),
      );
      return claimed === 'applied' ? 'applied' : 'skipped';
    },
  });
}
