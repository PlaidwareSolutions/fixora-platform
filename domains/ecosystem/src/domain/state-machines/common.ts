import { AppError } from '@fixora/platform-errors';

import type { Integration, WebhookDelivery } from '../aggregates/model.js';
import {
  ECOSYSTEM_INVALID_STATE_TRANSITION,
  ECOSYSTEM_PRECONDITION_NOT_MET,
} from '../errors/ecosystem-rule-errors.js';
import { assertThat, isRecord, isUuid, isVersionNumber } from '../value-objects/checks.js';
import {
  isEntitlementKey,
  isIntegrationState,
  isWebhookDeliveryState,
} from '../value-objects/vocabulary.js';
import { type MachineDefinition, targetOf } from './transitions.js';

/**
 * Helpers shared by the operations (FIX-ECO-003 plan section 4). Pure: no clock, no database, no
 * environment.
 */

/** Why a delivery ended `FAILED_FINAL` (decisions D-4, D-6): closed values only. */
export const DELIVERY_FINAL_REASONS = Object.freeze([
  // nothing was sent (FIX-ECO-006 D-8 `REFUSED_BEFORE_SEND`, and the recheck of D-7)
  'DESTINATION_REFUSED',
  'NOT_DELIVERABLE',
  'SECRET_UNAVAILABLE',
  // an attempt was made
  'PARTNER_REJECTED',
  'RETRY_SETTINGS_UNCONFIGURED',
  'RETRY_BUDGET_EXHAUSTED',
] as const);
export type DeliveryFinalReason = (typeof DELIVERY_FINAL_REASONS)[number];

/** The reasons a pre-send refusal may carry (`refuseDeliveryBeforeSend`, `abandonDelivery`). */
export const PRE_SEND_REASONS = Object.freeze([
  'DESTINATION_REFUSED',
  'NOT_DELIVERABLE',
  'SECRET_UNAVAILABLE',
] as const satisfies readonly DeliveryFinalReason[]);
export type PreSendReason = (typeof PRE_SEND_REASONS)[number];

export const isPreSendReason = (value: unknown): value is PreSendReason =>
  typeof value === 'string' && (PRE_SEND_REASONS as readonly string[]).includes(value);

/** Who asks for an integration move (decision D-8). */
export const ACTOR_KINDS = Object.freeze(['STAFF', 'AUTOMATION'] as const);
export type ActorKind = (typeof ACTOR_KINDS)[number];

/**
 * What an operation did, for FIX-ECO-002's audit and FIX-ECO-004's events: closed values and ids
 * only, never a URL, a variable name, an external id or a partner's wording.
 */
export interface TransitionRecord {
  readonly aggregate: string;
  readonly operation: string;
  readonly aggregateId: string;
  readonly versionRead: number;
  readonly from: string;
  readonly to: string;
  /** Integration moves: who asked (decision D-8). */
  readonly actor?: ActorKind;
  /** `failIntegrationTest`: how the test answer was classified (decision D-5). */
  readonly testAnswer?: 'NOT_PASSED';
  /** Every delivery move after an attempt: how the partner's answer was classified (decision D-5). */
  readonly answer?: 'CONFIRMED' | 'NOT_DELIVERED' | 'REJECTED' | 'AMBIGUOUS';
  /** Every move into `FAILED_FINAL`: why (decisions D-4, D-6). */
  readonly finalReason?: DeliveryFinalReason;
  /** Every move into `FAILED_FINAL` is flagged for a person (OD-W10-14 A; decision D-6). */
  readonly escalate?: true;
  /** `scheduleDeliveryRetry`: the retry setting the decision used (decision D-6). */
  readonly retrySettings?: { readonly maxAttempts: number };
  /** `scheduleDeliveryRetry` and `failDelivery`: the attempts made, this one included. */
  readonly attemptsMade?: number;
}

/** The first check of every operation: a pair the table does not hold is refused, nothing is written. */
export function moveTarget<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  from: State,
  operation: Operation,
): State {
  const to = targetOf(machine, from, operation);
  if (to === undefined) {
    throw new AppError(ECOSYSTEM_INVALID_STATE_TRANSITION, {
      details: { aggregate: machine.aggregate, from, operation },
    });
  }
  return to;
}

export const PRECONDITIONS = Object.freeze([
  'TEST_NOT_PASSED',
  'TEST_PASSED',
  'ANSWER_NOT_CONFIRMED',
  'ANSWER_CONFIRMED',
  'RETRY_NOT_DUE',
  'RETRY_STILL_ALLOWED',
  'STILL_DELIVERABLE',
] as const);
export type Precondition = (typeof PRECONDITIONS)[number];

export function precondition(name: Precondition): AppError {
  return new AppError(ECOSYSTEM_PRECONDITION_NOT_MET, { details: { precondition: name } });
}

/** Callers pass loaded aggregates; anything else is a programming error (the `TypeError` pattern). */
export function assertIntegration(value: unknown, operation: string): asserts value is Integration {
  assertThat(isRecord(value), operation, 'integration', 'a loaded integration');
  const i = value as Record<string, unknown>;
  assertThat(isUuid(i.id), operation, 'integration.id', 'a lowercase uuid');
  assertThat(isUuid(i.partnerId), operation, 'integration.partnerId', 'a lowercase uuid');
  assertThat(isVersionNumber(i.version), operation, 'integration.version', 'a version');
  assertThat(isIntegrationState(i.state), operation, 'integration.state', 'a known state');
}

export function assertDelivery(
  value: unknown,
  operation: string,
): asserts value is WebhookDelivery {
  assertThat(isRecord(value), operation, 'delivery', 'a loaded webhook delivery');
  const d = value as Record<string, unknown>;
  assertThat(isUuid(d.id), operation, 'delivery.id', 'a lowercase uuid');
  assertThat(isUuid(d.partnerId), operation, 'delivery.partnerId', 'a lowercase uuid');
  assertThat(isUuid(d.integrationId), operation, 'delivery.integrationId', 'a lowercase uuid');
  assertThat(
    isUuid(d.partnerEntitlementId),
    operation,
    'delivery.partnerEntitlementId',
    'a lowercase uuid',
  );
  assertThat(isEntitlementKey(d.eventType), operation, 'delivery.eventType', 'an event type');
  assertThat(isVersionNumber(d.version), operation, 'delivery.version', 'a version');
  assertThat(isWebhookDeliveryState(d.state), operation, 'delivery.state', 'a known state');
}

export function record(
  machine: MachineDefinition<string, string>,
  operation: string,
  subject: { readonly id: string; readonly version: number },
  from: string,
  to: string,
  extra: Partial<
    Pick<
      TransitionRecord,
      | 'actor'
      | 'testAnswer'
      | 'answer'
      | 'finalReason'
      | 'escalate'
      | 'retrySettings'
      | 'attemptsMade'
    >
  > = {},
): TransitionRecord {
  return Object.freeze({
    aggregate: machine.aggregate,
    operation,
    aggregateId: subject.id,
    versionRead: subject.version,
    from,
    to,
    ...extra,
  });
}
