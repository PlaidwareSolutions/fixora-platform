import { AppError } from '@fixora/platform-errors';

import type {
  CredentialReference,
  Integration,
  PartnerEntitlement,
  WebhookDelivery,
} from '../aggregates/model.js';
import {
  ECOSYSTEM_DELIVERY_NOT_PERMITTED,
  ECOSYSTEM_INBOUND_NOT_ACCEPTED,
  ECOSYSTEM_PROVENANCE_INCOMPLETE,
} from '../errors/ecosystem-rule-errors.js';
import {
  assertThat,
  isDate,
  isExternalToken,
  isLabel,
  isRecord,
  isUuid,
  isVariableName,
} from '../value-objects/checks.js';
import { type EntitlementKey, isIntegrationState } from '../value-objects/vocabulary.js';
import { OPERATING_INTEGRATION_STATES } from './transitions.js';

/**
 * The six invariants of Ecosystem specification section 6 as pure rules the application layer calls
 * (FIX-ECO-003 plan section 5, decisions D-7 and D-9 to D-11). No clock, no database, no
 * environment. Invariant 1 (adapters only) is structural and held by the boundary scan and
 * `sources.test.ts`; invariant 4 (outage isolation) by `deliveryAnswerStep` naming delivery moves
 * only, by the OD-W10-11 hook below, and by the workspace scan in `invariants.test.ts`.
 */

// the operating states (decision D-7): a DISABLED integration delivers nothing, accepts nothing ---

/** True only for an integration that delivers and accepts inbound events (`ACTIVE`, `DEGRADED`). */
export function isOperatingIntegration(state: unknown): boolean {
  return (
    isIntegrationState(state) && (OPERATING_INTEGRATION_STATES as readonly string[]).includes(state)
  );
}

/**
 * Inbound events (OD-W10-10 A): accepted only while the integration operates. A `DISABLED`
 * integration, or one never activated, accepts none; the refusal is decided before any statement.
 */
export function assertInboundAccepted(integration: Pick<Integration, 'state'>): void {
  assertThat(isRecord(integration), 'assertInboundAccepted', 'integration', 'an integration');
  if (!isOperatingIntegration(integration.state)) {
    throw new AppError(ECOSYSTEM_INBOUND_NOT_ACCEPTED, {
      details: { reason: 'INTEGRATION_NOT_OPERATING' },
    });
  }
}

// invariant 6: entitlement before delivery (OD-W10-12 A; the FIX-ECO-001 hand-off) ---------------

export interface EntitlementSubject {
  readonly partnerId: string;
  readonly eventType: EntitlementKey;
  readonly partnerEntitlementId: string;
}

/**
 * True only when `entitlement` is the named entitlement, of the same partner, for the same event
 * type, and was never revoked. Deny by default: a missing entitlement, another row, another
 * partner, another key or any revocation (whatever its time: a revocation is written once and is
 * never lifted; a re-grant is a new row the delivery does not name) is not current.
 */
export function isEntitlementCurrent(
  entitlement: PartnerEntitlement | undefined,
  subject: EntitlementSubject,
): boolean {
  if (!isRecord(entitlement)) return false;
  return (
    entitlement.id === subject.partnerEntitlementId &&
    entitlement.partnerId === subject.partnerId &&
    entitlement.entitlementKey === subject.eventType &&
    entitlement.revokedAt === null &&
    entitlement.revokedByUserId === null
  );
}

function entitlementRefused(): AppError {
  return new AppError(ECOSYSTEM_DELIVERY_NOT_PERMITTED, {
    details: { reason: 'ENTITLEMENT_NOT_CURRENT' },
  });
}

/**
 * The FIX-ECO-001 hand-off: a delivery may be created only under a CURRENT entitlement of its
 * partner for its event type. The composite key `webhook_deliveries_entitlement_fkey` cannot see a
 * revocation; this rule can. FIX-ECO-004 calls it in the transaction of the create, with the
 * entitlement read in that transaction.
 */
export function assertDeliveryCreatable(
  candidate: EntitlementSubject,
  entitlement: PartnerEntitlement | undefined,
): void {
  assertThat(isRecord(candidate), 'assertDeliveryCreatable', 'candidate', 'a new delivery');
  if (!isEntitlementCurrent(entitlement, candidate)) throw entitlementRefused();
}

/** The facts the recheck before an attempt reads in the command's transaction (decision D-7). */
export interface DeliveryFacts {
  readonly integration: Pick<Integration, 'id' | 'state'>;
  readonly entitlement: PartnerEntitlement | undefined;
}

export const DELIVERY_REFUSALS = Object.freeze([
  'INTEGRATION_NOT_OPERATING',
  'ENTITLEMENT_NOT_CURRENT',
] as const);
export type DeliveryRefusal = (typeof DELIVERY_REFUSALS)[number];

/**
 * Why an attempt may not be made now, or `undefined` when it may: the delivery's own integration
 * must operate (a `DISABLED` one delivers nothing) and its entitlement must be current (a revoked
 * entitlement stops the next delivery, OD-W10-12 A). Facts of another integration are the caller's
 * `TypeError`.
 */
export function deliveryRefusal(
  delivery: WebhookDelivery,
  facts: DeliveryFacts,
  operation: string,
): DeliveryRefusal | undefined {
  assertThat(isRecord(facts), operation, 'facts', 'the delivery facts');
  assertThat(isRecord(facts.integration), operation, 'facts.integration', 'an integration');
  assertThat(
    facts.integration.id === delivery.integrationId,
    operation,
    'facts.integration',
    "the delivery's own integration",
  );
  if (!isOperatingIntegration(facts.integration.state)) return 'INTEGRATION_NOT_OPERATING';
  if (!isEntitlementCurrent(facts.entitlement, delivery)) return 'ENTITLEMENT_NOT_CURRENT';
  return undefined;
}

export function assertDeliverable(
  delivery: WebhookDelivery,
  facts: DeliveryFacts,
  operation: string,
): void {
  const reason = deliveryRefusal(delivery, facts, operation);
  if (reason !== undefined) {
    throw new AppError(ECOSYSTEM_DELIVERY_NOT_PERMITTED, { details: { reason } });
  }
}

// invariant 3: idempotent delivery and inbound processing ----------------------------------------

/**
 * The id the receiver deduplicates by: the delivery's own id, the same on every attempt of it
 * (FIX-ECO-006: a redelivery with the same id is safe under retry, Constitution section 10 rule 4).
 */
export function deliveryIdempotencyKey(delivery: Pick<WebhookDelivery, 'id'>): string {
  assertThat(isUuid(delivery.id), 'deliveryIdempotencyKey', 'delivery.id', 'a lowercase uuid');
  return delivery.id;
}

/**
 * One delivery per canonical event per endpoint (`webhook_deliveries_event_key`): given the
 * delivery already stored under the candidate's key (or none), `CREATE` or `ALREADY_CREATED`; an
 * existing row under another key is the caller's `TypeError`.
 */
export function deliveryCreateStep(
  candidate: Pick<WebhookDelivery, 'webhookEndpointId' | 'sourceEventId'>,
  existing: Pick<WebhookDelivery, 'webhookEndpointId' | 'sourceEventId'> | undefined,
): 'CREATE' | 'ALREADY_CREATED' {
  if (existing === undefined) return 'CREATE';
  assertThat(
    existing.webhookEndpointId === candidate.webhookEndpointId &&
      existing.sourceEventId === candidate.sourceEventId,
    'deliveryCreateStep',
    'existing',
    "the delivery stored under the candidate's endpoint and event",
  );
  return 'ALREADY_CREATED';
}

export interface InboundEventKey {
  readonly partnerId: string;
  readonly partnerEventId: string;
}

/**
 * The key an inbound partner event is deduplicated by (OD-W10-10 A): the partner and the partner's
 * own event id, so two partners' ids never collide. An event without an id cannot be deduplicated
 * and is refused before anything is recorded.
 */
export function inboundEventKey(partnerId: unknown, partnerEventId: unknown): InboundEventKey {
  assertThat(isUuid(partnerId), 'inboundEventKey', 'partnerId', 'a lowercase uuid');
  if (!isExternalToken(partnerEventId)) {
    throw new AppError(ECOSYSTEM_INBOUND_NOT_ACCEPTED, {
      details: { reason: 'EVENT_ID_MISSING' },
    });
  }
  return Object.freeze({ partnerId: partnerId as string, partnerEventId });
}

/** `DUPLICATE` when an event with the same key was already recorded: it is processed once only. */
export function inboundStep(
  key: InboundEventKey,
  recorded: readonly InboundEventKey[],
): 'PROCESS' | 'DUPLICATE' {
  return recorded.some(
    (r) => r.partnerId === key.partnerId && r.partnerEventId === key.partnerEventId,
  )
    ? 'DUPLICATE'
    : 'PROCESS';
}

// invariant 2: external provenance ---------------------------------------------------------------

export const PROVENANCE_FIELDS = Object.freeze([
  'externalSource',
  'externalId',
  'sourceVersion',
  'lastSyncedAt',
] as const);

/**
 * Every record taken from a partner keeps its external source, external id, source version and
 * last-synced time (specification section 6, invariant 2). The first missing or malformed field is
 * named (a closed field name, never the value).
 */
export function assertExternalProvenance(value: unknown): void {
  const r = isRecord(value) ? value : {};
  const checks: readonly [(typeof PROVENANCE_FIELDS)[number], boolean][] = [
    ['externalSource', isLabel(r.externalSource)],
    ['externalId', isExternalToken(r.externalId)],
    ['sourceVersion', isExternalToken(r.sourceVersion)],
    ['lastSyncedAt', isDate(r.lastSyncedAt)],
  ];
  for (const [field, ok] of checks) {
    if (!ok) throw new AppError(ECOSYSTEM_PROVENANCE_INCOMPLETE, { details: { field } });
  }
}

// invariant 5: secret non-disclosure -------------------------------------------------------------

/** A key that names a secret or the place of one (FIX-ECO-001 D-16's list, plus the variable name). */
const SECRET_KEY =
  /secret|password|passphrase|token|credential|api_?key|private_?key|signing_?key|hmac|signature|bearer|cipher|encrypted|salt|otp|^pin$|variable_?name/i;

/**
 * The key paths of `value` that an ordinary read must not hold: a key naming a secret or a
 * variable name, or a string in the integration-secret variable format. Walks plain objects and
 * arrays; a cycle is visited once.
 */
export function disclosureFindings(value: unknown): readonly string[] {
  const findings: string[] = [];
  const seen = new WeakSet<object>();
  const walk = (node: unknown, path: string): void => {
    if (typeof node === 'string') {
      if (isVariableName(node)) findings.push(path === '' ? '(value)' : path);
      return;
    }
    if (typeof node !== 'object' || node === null || node instanceof Date) return;
    if (seen.has(node)) return;
    seen.add(node);
    for (const [key, child] of Object.entries(node)) {
      const at = path === '' ? key : `${path}.${key}`;
      if (SECRET_KEY.test(key)) findings.push(at);
      walk(child, at);
    }
  };
  walk(value, '');
  return Object.freeze(findings);
}

/** A read model about to leave the domain must hold nothing `disclosureFindings` reports. */
export function assertNoSecretDisclosure(value: unknown, operation: string): void {
  const findings = disclosureFindings(value);
  if (findings.length > 0) {
    throw new TypeError(`${operation}: an ordinary read must not hold ${findings.join(', ')}`);
  }
}

export interface CredentialReferenceView {
  readonly id: string;
  readonly integrationId: string;
  readonly purpose: CredentialReference['purpose'];
  readonly webhookEndpointId: string | null;
  readonly registeredAt: Date;
  readonly retiredAt: Date | null;
}

/**
 * The ordinary read of a credential reference: never the secret (none is stored) and never the
 * variable name (CONFIDENTIAL, and a secret typed into the name position would otherwise show;
 * FIX-ECO-001 D-7 residual risk). "Partner credentials/secrets are never returned after storage"
 * (specification section 18).
 */
export function credentialReferenceView(reference: CredentialReference): CredentialReferenceView {
  const view: CredentialReferenceView = Object.freeze({
    id: reference.id,
    integrationId: reference.integrationId,
    purpose: reference.purpose,
    webhookEndpointId: reference.webhookEndpointId,
    registeredAt: reference.registeredAt,
    retiredAt: reference.retiredAt,
  });
  assertNoSecretDisclosure(view, 'credentialReferenceView');
  return view;
}

// invariant 4 and OD-W10-11: the hook for automatic health moves ---------------------------------

/**
 * The named, versioned policy value under which automation may degrade or recover an integration
 * (OD-W10-11 A). NOT NAMED: until the owner names one, no automatic health move exists and only a
 * staff command degrades, recovers or disables. The requirement that names the value replaces
 * `null` with the policy reference and its evaluation; nothing else may.
 */
export const INTEGRATION_HEALTH_POLICY: {
  readonly policyName: string | null;
  readonly decision: string;
} = Object.freeze({ policyName: null, decision: 'OD-W10-11' });

/** False while OD-W10-11 names no policy value. */
export function automaticHealthMovePermitted(): boolean {
  return INTEGRATION_HEALTH_POLICY.policyName !== null;
}
