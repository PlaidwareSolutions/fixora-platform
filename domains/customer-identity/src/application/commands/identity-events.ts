import type { Transaction } from '@fixora/platform-database';
import type { OutboxEventInput } from '@fixora/platform-outbox';
import { type JsonObject, isRecord } from '@fixora/shared-types';

import {
  ACCOUNT_DELETION_CANCELLED,
  ACCOUNT_DELETION_REQUESTED,
  COMMUNICATION_PREFERENCE_CHANGED,
  CONSENT_GRANTED,
  CONSENT_WITHDRAWN,
  CUSTOMER_IDENTITY_PRODUCER,
  type CustomerIdentityEventIdentity,
  HOUSEHOLD_CREATED,
  HOUSEHOLD_MEMBER_INVITED,
  HOUSEHOLD_MEMBER_JOINED,
  HOUSEHOLD_OWNER_PROMOTED,
  ORGANIZATION_INVITATION_ACCEPTED,
  PRIVACY_EXPORT_REQUESTED,
  ORGANIZATION_INVITATION_CREATED,
  ORGANIZATION_MEMBERSHIP_ENDED,
  ORGANIZATION_MEMBERSHIP_STARTED,
  PROPERTY_ACCESS_GRANTED,
  PROPERTY_ACCESS_REVOKED,
  ROLE_ASSIGNED,
  ROLE_REVOKED,
  TERMS_ACCEPTED,
  USER_CLOSED,
  USER_DELETION_DUE,
  USER_REGISTERED,
  USER_REINSTATED,
  USER_SUSPENDED,
  USER_VERIFIED,
} from '../../contracts/events.js';
import type { CommandResult, CommandRuntime, IdentityEventFacts } from './command-support.js';

/**
 * The outbox inputs of the Customer & Identity events (FIX-ID-004 decisions D1, D3 and D6), built
 * from the event facts each command returns. Pure builders: they pick the registered payload's
 * fields from the facts, map the domain spellings to the contract's (`GRANTED` -> `granted`,
 * `version` -> `user_version`) and drop what the contract does not carry (`consent_id`,
 * `recorded_at`, `disabled_preferences`). A facts object of an unknown event type, or one missing a
 * field, is a `TypeError`: never a wrong or partial event. The outbox validates the whole envelope
 * against the registered schema before any statement (FIX-EVT-002).
 */

/** Who the envelope names: the command's audit actor (ADR-0012 R2 to R5). */
export interface EventActor {
  readonly type: 'user' | 'system';
  readonly id: string;
}

type PayloadBuilder = (facts: JsonObject) => Readonly<Record<string, unknown>>;

function field(facts: JsonObject, name: string, event: string): unknown {
  if (!Object.hasOwn(facts, name)) {
    throw new TypeError(`${event}: the event facts lack ${name}`);
  }
  return facts[name];
}

const pick =
  (event: string, names: readonly string[]): PayloadBuilder =>
  (facts) =>
    Object.freeze(Object.fromEntries(names.map((name) => [name, field(facts, name, event)])));

const account =
  (event: string): PayloadBuilder =>
  (facts) =>
    Object.freeze({
      user_id: field(facts, 'user_id', event),
      account_status: field(facts, 'account_status', event),
      // the registration's facts carry no version: a new user row is version 1
      user_version: Object.hasOwn(facts, 'version') ? facts.version : 1,
    });

const consent =
  (event: string, status: 'granted' | 'withdrawn'): PayloadBuilder =>
  (facts) => {
    const version = field(facts, 'policy_or_terms_version', event);
    return Object.freeze({
      user_id: field(facts, 'user_id', event),
      household_id: field(facts, 'household_id', event),
      consent_type: field(facts, 'consent_type', event),
      scope: field(facts, 'scope', event),
      status,
      ...(version === null ? {} : { policy_or_terms_version: version }),
      effective_at: field(facts, 'effective_at', event),
    });
  };

interface EventSpec {
  readonly identity: CustomerIdentityEventIdentity;
  readonly payload: PayloadBuilder;
}

const spec = (identity: CustomerIdentityEventIdentity, payload: PayloadBuilder): EventSpec =>
  Object.freeze({ identity, payload });

const ROLE_FIELDS = ['role_assignment_id', 'user_id', 'role_key', 'scope_type', 'scope_id'];
const ACCESS_FIELDS = ['property_access_grant_id', 'property_id', 'grantee_type', 'grantee_id'];

/** D1: the event each facts `eventType` stands for, and its payload builder (D3). */
const EVENT_SPECS: Readonly<Record<string, EventSpec>> = Object.freeze({
  // FIX-ENG-008 Part B (D-6): the sign-up's referral reference rides here and nowhere else in
  // Customer & Identity; absent when the sign-up carried none or one of the wrong shape
  USER_REGISTERED: spec(USER_REGISTERED, (facts) =>
    Object.freeze({
      ...account('USER_REGISTERED')(facts),
      ...(Object.hasOwn(facts, 'referral_reference')
        ? { referral_reference: facts.referral_reference }
        : {}),
    }),
  ),
  USER_VERIFIED: spec(USER_VERIFIED, account('USER_VERIFIED')),
  USER_SUSPENDED: spec(USER_SUSPENDED, account('USER_SUSPENDED')),
  USER_REINSTATED: spec(USER_REINSTATED, account('USER_REINSTATED')),
  USER_CLOSED: spec(USER_CLOSED, (facts) =>
    Object.freeze({
      ...account('USER_CLOSED')(facts),
      ended_memberships: field(facts, 'ended_memberships', 'USER_CLOSED'),
      promotions: field(facts, 'promotions', 'USER_CLOSED'),
    }),
  ),
  HOUSEHOLD_CREATED: spec(
    HOUSEHOLD_CREATED,
    pick('HOUSEHOLD_CREATED', [
      'household_id',
      'created_by_user_id',
      'household_member_id',
      'household_role',
    ]),
  ),
  HOUSEHOLD_MEMBER_INVITED: spec(
    HOUSEHOLD_MEMBER_INVITED,
    pick('HOUSEHOLD_MEMBER_INVITED', ['household_id', 'invitation_id', 'invited_by_user_id']),
  ),
  HOUSEHOLD_MEMBER_JOINED: spec(
    HOUSEHOLD_MEMBER_JOINED,
    pick('HOUSEHOLD_MEMBER_JOINED', [
      'household_id',
      'invitation_id',
      'household_member_id',
      'user_id',
      'household_role',
    ]),
  ),
  HOUSEHOLD_OWNER_PROMOTED: spec(
    HOUSEHOLD_OWNER_PROMOTED,
    pick('HOUSEHOLD_OWNER_PROMOTED', [
      'household_id',
      'household_member_id',
      'user_id',
      'household_role',
      'closed_user_id',
    ]),
  ),
  PROPERTY_ACCESS_GRANTED: spec(
    PROPERTY_ACCESS_GRANTED,
    pick('PROPERTY_ACCESS_GRANTED', ACCESS_FIELDS),
  ),
  PROPERTY_ACCESS_REVOKED: spec(
    PROPERTY_ACCESS_REVOKED,
    pick('PROPERTY_ACCESS_REVOKED', ACCESS_FIELDS),
  ),
  CONSENT_GRANTED: spec(CONSENT_GRANTED, consent('CONSENT_GRANTED', 'granted')),
  CONSENT_WITHDRAWN: spec(CONSENT_WITHDRAWN, consent('CONSENT_WITHDRAWN', 'withdrawn')),
  TERMS_ACCEPTED: spec(TERMS_ACCEPTED, (facts) =>
    Object.freeze({
      user_id: field(facts, 'user_id', 'TERMS_ACCEPTED'),
      terms_acceptance_id: field(facts, 'terms_acceptance_id', 'TERMS_ACCEPTED'),
      document_type: field(facts, 'document_type', 'TERMS_ACCEPTED'),
      terms_version: field(facts, 'version', 'TERMS_ACCEPTED'),
      accepted_at: field(facts, 'accepted_at', 'TERMS_ACCEPTED'),
    }),
  ),
  COMMUNICATION_PREFERENCE_CHANGED: spec(
    COMMUNICATION_PREFERENCE_CHANGED,
    pick('COMMUNICATION_PREFERENCE_CHANGED', ['user_id', 'channel', 'topic', 'enabled']),
  ),
  ROLE_ASSIGNED: spec(ROLE_ASSIGNED, pick('ROLE_ASSIGNED', ROLE_FIELDS)),
  ROLE_REVOKED: spec(ROLE_REVOKED, pick('ROLE_REVOKED', ROLE_FIELDS)),
  USER_DELETION_DUE: spec(
    USER_DELETION_DUE,
    pick('USER_DELETION_DUE', ['user_id', 'effective_at']),
  ),
  // FIX-ID-006 Part A: identifiers and the instant only
  ACCOUNT_DELETION_REQUESTED: spec(
    ACCOUNT_DELETION_REQUESTED,
    pick('ACCOUNT_DELETION_REQUESTED', [
      'deletion_request_id',
      'user_id',
      'origin',
      'requested_at',
    ]),
  ),
  ACCOUNT_DELETION_CANCELLED: spec(
    ACCOUNT_DELETION_CANCELLED,
    pick('ACCOUNT_DELETION_CANCELLED', ['deletion_request_id', 'user_id', 'cancelled_at']),
  ),
  // FIX-ID-006 Part C: identifiers and the instant only
  PRIVACY_EXPORT_REQUESTED: spec(
    PRIVACY_EXPORT_REQUESTED,
    pick('PRIVACY_EXPORT_REQUESTED', ['export_id', 'user_id', 'requested_at']),
  ),
  // FIX-ID-007: identifiers, role keys and the expiry only; no event ever carries the link or secret
  ORGANIZATION_MEMBERSHIP_STARTED: spec(
    ORGANIZATION_MEMBERSHIP_STARTED,
    pick('ORGANIZATION_MEMBERSHIP_STARTED', [
      'organization_membership_id',
      'organization_id',
      'user_id',
      'invitation_id',
    ]),
  ),
  ORGANIZATION_MEMBERSHIP_ENDED: spec(
    ORGANIZATION_MEMBERSHIP_ENDED,
    pick('ORGANIZATION_MEMBERSHIP_ENDED', [
      'organization_membership_id',
      'organization_id',
      'user_id',
      'end_cause',
    ]),
  ),
  ORGANIZATION_INVITATION_CREATED: spec(
    ORGANIZATION_INVITATION_CREATED,
    pick('ORGANIZATION_INVITATION_CREATED', [
      'invitation_id',
      'organization_id',
      'invited_by_user_id',
      'role_keys',
      'expires_at',
    ]),
  ),
  ORGANIZATION_INVITATION_ACCEPTED: spec(
    ORGANIZATION_INVITATION_ACCEPTED,
    pick('ORGANIZATION_INVITATION_ACCEPTED', [
      'invitation_id',
      'organization_id',
      'accepted_by_user_id',
      'organization_membership_id',
      'role_keys',
    ]),
  ),
});

/** The facts' domain aggregate spelling to the envelope's `aggregate_type`. */
const AGGREGATE_TYPES: Readonly<Record<string, string>> = Object.freeze({
  user: 'User',
  household: 'Household',
  consent: 'Consent',
  terms_acceptance: 'TermsAcceptance',
  deletion_request: 'DeletionRequest',
  export_request: 'ExportRequest',
  communication_preference: 'CommunicationPreference',
  role_assignment: 'RoleAssignment',
  property_access_grant: 'PropertyAccessGrant',
  organization_membership: 'OrganizationMembership',
  organization_invitation: 'OrganizationInvitation',
});

/**
 * One event's outbox input (D6): `producer` `customer-identity`, the facts' aggregate, the actor,
 * `occurred_at` the command's one clock reading, `market_id` `null` (no Identity aggregate has a
 * market), `causation_id` `null` (a consumer's unit of work supplies its own).
 */
export function identityEvent(
  facts: IdentityEventFacts,
  actor: EventActor,
  occurredAt: Date,
): OutboxEventInput {
  if (!isRecord(facts) || typeof facts.eventType !== 'string') {
    throw new TypeError('identityEvent: facts must name an event type');
  }
  const entry = Object.hasOwn(EVENT_SPECS, facts.eventType)
    ? EVENT_SPECS[facts.eventType]
    : undefined;
  if (entry === undefined) {
    throw new TypeError(`identityEvent: ${facts.eventType} is not a Customer & Identity event`);
  }
  const aggregateType = Object.hasOwn(AGGREGATE_TYPES, facts.aggregateType)
    ? AGGREGATE_TYPES[facts.aggregateType]
    : undefined;
  if (aggregateType === undefined) {
    throw new TypeError(`identityEvent: unknown aggregate type ${facts.aggregateType}`);
  }
  const actorType: unknown = isRecord(actor) ? actor.type : undefined;
  if (actorType !== 'user' && actorType !== 'system') {
    throw new TypeError('identityEvent: actor must be { type: user | system, id }');
  }
  return Object.freeze({
    event_type: entry.identity.eventType,
    event_version: entry.identity.version,
    producer: CUSTOMER_IDENTITY_PRODUCER,
    aggregate_type: aggregateType,
    aggregate_id: facts.aggregateId,
    occurred_at: occurredAt,
    actor_type: actor.type,
    actor_id: actor.id,
    market_id: null,
    causation_id: null,
    payload: entry.payload(facts.facts),
  });
}

/**
 * D6: appends a command's events in the caller's transaction, after its state change and audit
 * row: `event`, then `additionalEvents` in order. An `unchanged` result appends nothing. The
 * envelope names `actor` for `event`; additional events name `additionalActor`, which must be
 * given whenever there are any (fail closed: the registration's `ROLE_ASSIGNED` is recorded as its
 * system actor, never silently as the registering user). Returns the result unchanged.
 */
export async function appendCommandEvents<D>(
  runtime: CommandRuntime,
  tx: Transaction,
  actor: EventActor,
  result: CommandResult<D>,
  additionalActor?: EventActor,
): Promise<CommandResult<D>> {
  const additional = result.additionalEvents ?? [];
  if (additional.length > 0 && additionalActor === undefined) {
    throw new TypeError(
      'appendCommandEvents: additional events need their actor (FIX-ID-004 D6): pass additionalActor',
    );
  }
  if (result.outcome === 'unchanged' || result.event === null) {
    if (additional.length > 0) {
      throw new TypeError('appendCommandEvents: additional events without a primary event');
    }
    return result;
  }
  if (result.event.eventType === null) {
    throw new TypeError('appendCommandEvents: a changed result must name its event type');
  }
  const occurredAt = runtime.clock();
  await runtime.outbox.append(tx, identityEvent(result.event, actor, occurredAt));
  if (additionalActor === undefined) return result;
  for (const facts of additional) {
    await runtime.outbox.append(tx, identityEvent(facts, additionalActor, occurredAt));
  }
  return result;
}
