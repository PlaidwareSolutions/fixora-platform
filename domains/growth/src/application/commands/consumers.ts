import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import {
  type ConsumerEffect,
  type EventConsumer,
  defineEventConsumer,
} from '@fixora/platform-idempotency';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import type { CampaignRecipient, ErasureIntent } from '../../domain/aggregates/model.js';
import { GROWTH_CAMPAIGN_RUN_NOT_FOUND } from '../../domain/errors/growth-errors.js';
import { GROWTH_ERASURE_OUT_OF_ORDER } from '../../domain/errors/growth-event-errors.js';
import {
  type ObservedEvent,
  factAfterReminder,
} from '../../domain/state-machines/invariant-rules.js';
import {
  type ContactEventCause,
  recordSendFailure,
  recordSent,
  suppressOnContactEvent,
} from '../../domain/state-machines/recipient-operations.js';
import { isRecord, isUuid } from '../../domain/value-objects/checks.js';
import type { ServiceRequestPropertyFacts, ServiceRequestPropertyPort } from '../ports/ports.js';
import { saveAndAudit } from './recipient-commands.js';
import { type GrowthRuntime, type SystemActor, auditChange, systemActorOf } from './runtime.js';

/**
 * The Growth consumers (FIX-GROW-004 Part A plan D-5 to D-7; specification section 10; ADR-0017).
 * Each runs inside the platform's `consumeOnce` unit of work (one marker per consumer and event),
 * with its own registered system actor, and is idempotent by state as well: a redelivery finds
 * nothing pending and writes nothing.
 *
 * - `growth.consent-withdrawn` (`CONSENT_WITHDRAWN`, consent type `marketing` only) and
 *   `growth.preference-changed` (`COMMUNICATION_PREFERENCE_CHANGED`, topic `marketing` switched off
 *   on any channel) suppress every `CANDIDATE` or `ELIGIBLE` recipient of the person, in every
 *   campaign, each with its `CAMPAIGN_RECIPIENT_SUPPRESSED` event (D-5). A send already requested
 *   is not touched: Engagement rechecks consent at delivery (invariant 2). Anything else is
 *   acknowledged with no write.
 * - The erasure participant (D-7; the FIX-ENG-004 shape): `growth.deletion-due` records the Growth
 *   tombstone of the user, `REQUESTED`, and suppresses the person's pending recipients at once;
 *   `growth.erasure-requested` links it to the account intent and its generation (creating it, and
 *   suppressing, if that event arrived first) and re-opens a `VETOED` tombstone on a higher
 *   generation; `growth.deletion-cleared` and `growth.deletion-vetoed` store Trust & Risk's answer
 *   for the account intent (`source_domain = customer-identity`); a decision for an intent or a
 *   generation not yet seen is the retryable `GROWTH_ERASURE_OUT_OF_ORDER`.
 *
 * - The send-outcome consumers (FIX-GROW-004 Part B, plan section 13; FIX-ENG-007 I-2):
 *   `growth.notification-delivered` (`NOTIFICATION_DELIVERED`) and `growth.notification-failed`
 *   (`NOTIFICATION_FAILED`) act only on the one event per promotional send that carries the
 *   recipient reference and its outcome. `DELIVERED` moves the recipient `SEND_REQUESTED -> SENT`;
 *   `REFUSED` and `FAILED` move it `SEND_REQUESTED -> FAILED` with the matching reason. Every other
 *   event, an outcome the consumer's own event cannot carry, an unknown recipient and a recipient
 *   no longer `SEND_REQUESTED` are acknowledged with no write: an ambiguous answer never becomes
 *   `SENT` (specification section 17), and nothing here is retried forever.
 *
 * - The fact consumers (FIX-VS-011 plan section 10; OD-W9-10 A): `growth.service-requested`
 *   (`SERVICE_REQUESTED`) and `growth.work-completed` (`WORK_COMPLETED`) record that a home whose
 *   reminder was sent later asked for service, or had a job completed. A fact only: the recipient
 *   stays `SENT`, no event is published and nothing says the reminder caused it.
 *
 * No log line, audit row or error carries the person's id.
 */

export const CONTACT_CONSUMERS = Object.freeze({
  consentWithdrawn: 'growth.consent-withdrawn',
  preferenceChanged: 'growth.preference-changed',
} as const);

/** FIX-GROW-004 Part B: the consumers of Engagement's settling events (FIX-ENG-007 I-2). */
export const SEND_OUTCOME_CONSUMERS = Object.freeze({
  delivered: 'growth.notification-delivered',
  failed: 'growth.notification-failed',
} as const);

/** FIX-VS-011 plan F-1: the consumers that record what followed a reminder (OD-W9-10 A). */
export const FACT_CONSUMERS = Object.freeze({
  serviceRequested: 'growth.service-requested',
  workCompleted: 'growth.work-completed',
} as const);

export const ERASURE_CONSUMERS = Object.freeze({
  deletionDue: 'growth.deletion-due',
  erasureRequested: 'growth.erasure-requested',
  cleared: 'growth.deletion-cleared',
  vetoed: 'growth.deletion-vetoed',
} as const);

/** The `source_domain` of the account intent in a Trust & Risk decision. */
export const ACCOUNT_SOURCE_DOMAIN = 'customer-identity';
/** Customer & Identity's consent type and preference topic of marketing (OD-W9-03). */
export const MARKETING = 'marketing';
/** How many pending recipients are read per page while suppressing a person: an engineering bound. */
const SUPPRESS_PAGE = 100;
/** How many reminded recipients of one home are read per page: an engineering bound. */
const FACT_PAGE = 100;
/** The channel the consent is read on; the marketing consent is one per person, whatever the channel. */
const CONSENT_READ_CHANNEL = 'in_app';

const lower = (value: unknown): unknown =>
  typeof value === 'string' ? value.toLowerCase() : value;

function fieldsOf(
  event: EventEnvelope,
  consumer: string,
  fields: readonly string[],
): Readonly<Record<string, unknown>> {
  const payload: unknown = event.payload;
  if (!isRecord(payload) || fields.some((field) => payload[field] === undefined)) {
    throw new TypeError(`${consumer}: the payload lacks a required field`);
  }
  return payload;
}

const uuidOf = (payload: Readonly<Record<string, unknown>>, field: string, consumer: string) => {
  const id = lower(payload[field]);
  if (!isUuid(id)) throw new TypeError(`${consumer}: ${field} is not a uuid`);
  return id;
};

const dateOf = (value: unknown, consumer: string): Date => {
  const date = typeof value === 'string' ? new Date(value) : new Date(Number.NaN);
  if (!Number.isFinite(date.getTime())) throw new TypeError(`${consumer}: an instant is invalid`);
  return date;
};

const generationOf = (value: unknown, consumer: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`${consumer}: the generation is invalid`);
  }
  return value;
};

/**
 * D-5: every pending recipient of the person becomes `SUPPRESSED` with the cause's reason, each
 * saved by compare-and-set on the state read, with its event and its audit row, in the consumer's
 * transaction. Returns how many moved.
 */
export async function suppressPendingRecipients(
  runtime: GrowthRuntime,
  tx: Transaction,
  actor: SystemActor,
  userId: string,
  cause: ContactEventCause,
): Promise<number> {
  const { recipients, runs } = runtime.repositories;
  let moved = 0;
  for (;;) {
    const page = await recipients.listPendingRecipientsOfUser(tx, userId, SUPPRESS_PAGE);
    if (page.length === 0) return moved;
    for (const recipient of page) {
      const run = await runs.loadRun(tx, recipient.campaignRunId);
      if (run === undefined) throw new AppError(GROWTH_CAMPAIGN_RUN_NOT_FOUND);
      const move = suppressOnContactEvent(recipient, cause);
      await saveAndAudit(runtime, tx, actor, recipient, move, { cause }, { run });
      moved += 1;
    }
  }
}

// contact consumers (D-5) ------------------------------------------------------------------------

async function onConsentWithdrawn(
  runtime: GrowthRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = CONTACT_CONSUMERS.consentWithdrawn;
  const payload = fieldsOf(event, name, ['user_id', 'consent_type']);
  // another consent type (media capture, AI training, ...) is not Growth's
  if (payload.consent_type !== MARKETING) return 'skipped';
  const userId = uuidOf(payload, 'user_id', name);
  const moved = await suppressPendingRecipients(
    runtime,
    tx,
    systemActorOf(runtime, name),
    userId,
    'MARKETING_CONSENT_WITHDRAWN',
  );
  return moved > 0 ? 'applied' : 'skipped';
}

async function onPreferenceChanged(
  runtime: GrowthRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = CONTACT_CONSUMERS.preferenceChanged;
  const payload = fieldsOf(event, name, ['user_id', 'channel', 'topic', 'enabled']);
  if (typeof payload.enabled !== 'boolean') {
    throw new TypeError(`${name}: enabled is not a boolean`);
  }
  // only switching marketing off suppresses; switching it on decides nothing (read live later)
  if (payload.topic !== MARKETING || payload.enabled) return 'skipped';
  const userId = uuidOf(payload, 'user_id', name);
  const moved = await suppressPendingRecipients(
    runtime,
    tx,
    systemActorOf(runtime, name),
    userId,
    'MARKETING_PREFERENCE_DISABLED',
  );
  return moved > 0 ? 'applied' : 'skipped';
}

// the send-outcome consumers (Part B) -----------------------------------------------------------

/** The outcome codes each settling event may carry (the pairings of Engagement's v2 schemas). */
const OUTCOME_KINDS = Object.freeze({
  [SEND_OUTCOME_CONSUMERS.delivered]: Object.freeze({ DELIVERED: 'ACCEPTED' }),
  [SEND_OUTCOME_CONSUMERS.failed]: Object.freeze({ REFUSED: 'REFUSED', FAILED: 'FAILED' }),
} as const);

/**
 * One settling event (FIX-ENG-007 I-2). In order:
 * 1. an event that names no recipient (every transactional notice, every non-settling event, and
 *    every version 1 event) is not an outcome: skipped;
 * 2. a notice that is not promotional, a failed attempt that is not final, and an outcome code this
 *    consumer's event cannot carry are ambiguous: nothing moves (section 17);
 * 3. a recipient Growth does not hold (erased since, or never Growth's) is skipped: no later
 *    delivery could find it either, so a retry would never end;
 * 4. a recipient no longer `SEND_REQUESTED` is skipped: a redelivery past the marker, and there is
 *    no `SENT -> FAILED` (FIX-GROW-003 D-5);
 * 5. otherwise the move, by compare-and-set on the state read, with its audit row under this
 *    consumer's own actor. Section 9 names no sent or failed event and none is published.
 */
async function onSendOutcome(
  runtime: GrowthRuntime,
  tx: Transaction,
  event: EventEnvelope,
  name: keyof typeof OUTCOME_KINDS,
): Promise<ConsumerEffect> {
  const payload: unknown = event.payload;
  if (!isRecord(payload)) throw new TypeError(`${name}: the payload is not an object`);
  const reference = payload.campaign_recipient_id;
  if (reference === undefined || reference === null) return 'skipped';
  // the schema already holds these pairings; read again here so that a contract regression can
  // never turn a transactional notice or a failed attempt into an outcome (review m-3)
  if (payload.message_class !== 'PROMOTIONAL') return 'skipped';
  if (name === SEND_OUTCOME_CONSUMERS.failed && payload.final !== true) return 'skipped';
  const recipientId = uuidOf(payload, 'campaign_recipient_id', name);
  const code = payload.campaign_send_outcome;
  const kinds: Readonly<Record<string, string>> = OUTCOME_KINDS[name];
  const kind = typeof code === 'string' && Object.hasOwn(kinds, code) ? kinds[code] : undefined;
  if (kind === undefined) return 'skipped';
  const { recipients, runs } = runtime.repositories;
  const recipient = await recipients.loadRecipient(tx, recipientId);
  if (recipient === undefined) return 'skipped';
  if (recipient.state !== 'SEND_REQUESTED') return 'skipped';
  const run = await runs.loadRun(tx, recipient.campaignRunId);
  if (run === undefined) throw new AppError(GROWTH_CAMPAIGN_RUN_NOT_FOUND);
  const outcome = Object.freeze({ kind });
  const move =
    kind === 'ACCEPTED' ? recordSent(recipient, outcome) : recordSendFailure(recipient, outcome);
  await saveAndAudit(
    runtime,
    tx,
    systemActorOf(runtime, name),
    recipient,
    move,
    { send_outcome: code },
    { run },
  );
  return 'applied';
}

// what followed a reminder (FIX-VS-011 plan section 10; OD-W9-10 A) -------------------------------

/**
 * F-5: a fact about a person is recorded only while their marketing consent stands and no erasure
 * tombstone exists, both read when the event is processed. `UNDECIDED` is Customer & Identity's
 * answer for a person who consented but may not list in-app notices: no fact for that person, and
 * the others of the home go on. A failed read or an answer outside the vocabulary throws, so the
 * delivery is retried and nothing is guessed.
 */
async function mayRecordFact(
  runtime: GrowthRuntime,
  tx: Transaction,
  userId: string,
  name: string,
): Promise<boolean> {
  if (await runtime.repositories.erasures.hasErasureIntent(tx, userId)) return false;
  const facts = await runtime.ports.contact.readMarketingContact(userId, CONSENT_READ_CHANNEL);
  // the adapter passes the answer on as read, so it is checked here
  const consent: string = facts.consent;
  if (consent === 'GRANTED') return true;
  if (consent === 'NOT_GRANTED' || consent === 'UNDECIDED') return false;
  throw new TypeError(`${name}: the consent answer is unknown`);
}

/**
 * F-2, F-4 to F-6: one fact per reminded recipient of the home, each with its audit row. F-8: when
 * somebody else asked for the service, the fact is about that person too, so the same rule holds for
 * them. The requester is read only when a fact would otherwise be recorded, and once per delivery.
 */
async function recordFacts(
  runtime: GrowthRuntime,
  tx: Transaction,
  name: string,
  request: ServiceRequestPropertyFacts,
  observed: ObservedEvent,
): Promise<ConsumerEffect> {
  const { recipients, attributions } = runtime.repositories;
  const actor = systemActorOf(runtime, name);
  let requesterAllows: boolean | undefined;
  let created = 0;
  let after: string | null = null;
  for (;;) {
    const page: readonly CampaignRecipient[] = await recipients.listSentRecipientsOfProperty(
      tx,
      request.propertyId,
      FACT_PAGE,
      after,
    );
    for (const recipient of page) {
      const fact = factAfterReminder(recipient, observed);
      if (fact === undefined) continue;
      if (!(await mayRecordFact(runtime, tx, recipient.recipientUserId, name))) continue;
      if (recipient.recipientUserId !== request.requesterUserId) {
        requesterAllows ??= await mayRecordFact(runtime, tx, request.requesterUserId, name);
        if (!requesterAllows) continue;
      }
      const recorded = await attributions.recordAttribution(tx, fact);
      if (!recorded.created) continue;
      await auditChange(runtime, tx, {
        actor,
        action: 'growth.recipient.record_later_event',
        resource: { type: 'campaign_recipient', id: recipient.id },
        before: null,
        after: { source_event_type: observed.eventType },
      });
      created += 1;
    }
    const last = page.at(-1);
    if (last === undefined || page.length < FACT_PAGE) return created > 0 ? 'applied' : 'skipped';
    after = last.id;
  }
}

const observedOf = (event: EventEnvelope, eventType: string, consumer: string): ObservedEvent =>
  Object.freeze({
    eventId: event.event_id.toLowerCase(),
    eventType,
    occurredAt: dateOf(event.occurred_at, consumer),
  });

/** The home and the requester are named by the event itself. */
async function onServiceRequested(
  runtime: GrowthRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = FACT_CONSUMERS.serviceRequested;
  const payload = fieldsOf(event, name, ['property_id', 'requester_user_id']);
  const request = Object.freeze({
    propertyId: uuidOf(payload, 'property_id', name),
    requesterUserId: uuidOf(payload, 'requester_user_id', name),
  });
  return recordFacts(runtime, tx, name, request, observedOf(event, 'SERVICE_REQUESTED', name));
}

/** F-3: the event names the request; its home and requester are read from Marketplace Fulfillment. */
async function onWorkCompleted(
  runtime: GrowthRuntime,
  tx: Transaction,
  event: EventEnvelope,
  requests: ServiceRequestPropertyPort,
): Promise<ConsumerEffect> {
  const name = FACT_CONSUMERS.workCompleted;
  const requestId = uuidOf(
    fieldsOf(event, name, ['service_request_id']),
    'service_request_id',
    name,
  );
  const observed = observedOf(event, 'WORK_COMPLETED', name);
  const request = await requests.readRequestFacts(requestId);
  if (request === undefined) return 'skipped';
  return recordFacts(runtime, tx, name, request, observed);
}

// the erasure participant (D-7) ------------------------------------------------------------------

async function auditIntent(
  runtime: GrowthRuntime,
  tx: Transaction,
  key: string,
  action: string,
  intent: ErasureIntent,
  before: string | null,
  extra: Readonly<Record<string, number>> = {},
): Promise<void> {
  await runtime.audit(tx, {
    actor: { type: 'system', id: systemActorOf(runtime, key).actorId },
    action,
    resource: { type: 'erasure_intent', id: intent.id },
    ...(before === null ? {} : { before: { phase: before } }),
    after: { phase: intent.phase, generation: intent.generation, ...extra },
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

/** A new tombstone: audited, and the person's pending recipients suppressed at once. */
async function opened(
  runtime: GrowthRuntime,
  tx: Transaction,
  name: string,
  intent: ErasureIntent,
): Promise<void> {
  const suppressed = await suppressPendingRecipients(
    runtime,
    tx,
    systemActorOf(runtime, name),
    intent.userId,
    'ACCOUNT_ERASURE_DUE',
  );
  await auditIntent(runtime, tx, name, 'growth.erasure.requested', intent, null, {
    suppressed_recipients: suppressed,
  });
}

/** Phase 1 (`USER_DELETION_DUE`): the tombstone, or the one that already exists. */
async function onDeletionDue(
  runtime: GrowthRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = ERASURE_CONSUMERS.deletionDue;
  const payload = fieldsOf(event, name, ['user_id', 'effective_at']);
  const userId = uuidOf(payload, 'user_id', name);
  const { created, intent } = await runtime.repositories.erasures.openIntent(tx, {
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
  runtime: GrowthRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = ERASURE_CONSUMERS.erasureRequested;
  const { erasures } = runtime.repositories;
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
    await auditIntent(runtime, tx, name, 'growth.erasure.linked', linked, intent.phase);
    return 'applied';
  }
  if (intent.accountIntentId !== accountIntentId) {
    throw new TypeError(`${name}: the user's open tombstone follows another account intent`);
  }
  if (generation === intent.generation) return 'skipped';
  if (intent.phase !== 'VETOED') {
    // a higher generation only follows a veto; anything else is a producer fault for an operator
    throw new AppError(GROWTH_ERASURE_OUT_OF_ORDER);
  }
  const reopened = await erasures.saveIntent(tx, {
    ...intentFields(intent),
    phase: 'REQUESTED',
    generation,
    requestedAt,
    erasableFrom: null,
    decidedAt: null,
  });
  await auditIntent(runtime, tx, name, 'growth.erasure.reopened', reopened, intent.phase);
  return 'applied';
}

/** The tombstone a Trust & Risk decision answers, or why it is skipped or retried. */
async function decided(
  runtime: GrowthRuntime,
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
  const intent = await runtime.repositories.erasures.findIntentByAccountIntent(tx, accountIntentId);
  // not yet linked (the request is still on its way) or a generation not yet seen: retried
  if (intent === undefined || generation > intent.generation) {
    throw new AppError(GROWTH_ERASURE_OUT_OF_ORDER);
  }
  if (generation < intent.generation || intent.phase === 'DELETED') return { skip: true };
  return { skip: false, intent, payload };
}

async function onCleared(
  runtime: GrowthRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = ERASURE_CONSUMERS.cleared;
  const found = await decided(runtime, tx, event, name, ['window_ends_at']);
  if (found.skip) return 'skipped';
  const { intent, payload } = found;
  // only a REQUESTED tombstone is cleared; a veto that arrived first wins (ADR-0017)
  if (intent.phase !== 'REQUESTED') return 'skipped';
  const cleared = await runtime.repositories.erasures.saveIntent(tx, {
    ...intentFields(intent),
    phase: 'CLEARED',
    erasableFrom: dateOf(payload.window_ends_at, name),
    decidedAt: dateOf(payload.decided_at, name),
  });
  await auditIntent(runtime, tx, name, 'growth.erasure.cleared', cleared, intent.phase);
  return 'applied';
}

async function onVetoed(
  runtime: GrowthRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = ERASURE_CONSUMERS.vetoed;
  const found = await decided(runtime, tx, event, name, []);
  if (found.skip) return 'skipped';
  const { intent, payload } = found;
  if (intent.phase === 'VETOED') return 'skipped';
  const vetoed = await runtime.repositories.erasures.saveIntent(tx, {
    ...intentFields(intent),
    phase: 'VETOED',
    decidedAt: dateOf(payload.decided_at, name),
  });
  await auditIntent(runtime, tx, name, 'growth.erasure.vetoed', vetoed, intent.phase);
  return 'applied';
}

type Handler = (r: GrowthRuntime, tx: Transaction, e: EventEnvelope) => Promise<ConsumerEffect>;

function consumerOf(
  runtime: GrowthRuntime,
  name: string,
  eventType: string,
  handle: Handler,
  versions: readonly number[] = [1],
): EventConsumer {
  // an unregistered actor key fails the composition, not the first delivery
  systemActorOf(runtime, name);
  return defineEventConsumer({
    name,
    eventType,
    versions: [...versions],
    handle: (tx, e) => handle(runtime, tx, e),
  });
}

/** The two contact consumers (D-5). */
export function createContactConsumers(runtime: GrowthRuntime): readonly EventConsumer[] {
  return Object.freeze([
    consumerOf(
      runtime,
      CONTACT_CONSUMERS.consentWithdrawn,
      CONSUMED_EVENT_TYPES.CONSENT_WITHDRAWN,
      onConsentWithdrawn,
    ),
    consumerOf(
      runtime,
      CONTACT_CONSUMERS.preferenceChanged,
      CONSUMED_EVENT_TYPES.COMMUNICATION_PREFERENCE_CHANGED,
      onPreferenceChanged,
    ),
  ]);
}

/**
 * The two send-outcome consumers (Part B). Version 1 of either event carries no campaign field: it
 * is accepted and skipped, so a row written before version 2 settles and is never parked.
 */
export function createSendOutcomeConsumers(runtime: GrowthRuntime): readonly EventConsumer[] {
  return Object.freeze([
    consumerOf(
      runtime,
      SEND_OUTCOME_CONSUMERS.delivered,
      CONSUMED_EVENT_TYPES.NOTIFICATION_DELIVERED,
      (r, tx, e) => onSendOutcome(r, tx, e, SEND_OUTCOME_CONSUMERS.delivered),
      [1, 2],
    ),
    consumerOf(
      runtime,
      SEND_OUTCOME_CONSUMERS.failed,
      CONSUMED_EVENT_TYPES.NOTIFICATION_FAILED,
      (r, tx, e) => onSendOutcome(r, tx, e, SEND_OUTCOME_CONSUMERS.failed),
      [1, 2],
    ),
  ]);
}

/** The two fact consumers (FIX-VS-011 plan F-1). */
export function createFactConsumers(
  runtime: GrowthRuntime,
  requests: ServiceRequestPropertyPort,
): readonly EventConsumer[] {
  return Object.freeze([
    consumerOf(
      runtime,
      FACT_CONSUMERS.serviceRequested,
      CONSUMED_EVENT_TYPES.SERVICE_REQUESTED,
      onServiceRequested,
    ),
    consumerOf(
      runtime,
      FACT_CONSUMERS.workCompleted,
      CONSUMED_EVENT_TYPES.WORK_COMPLETED,
      (r, tx, e) => onWorkCompleted(r, tx, e, requests),
    ),
  ]);
}

/** The four erasure consumers (D-7). */
export function createErasureConsumers(runtime: GrowthRuntime): readonly EventConsumer[] {
  return Object.freeze([
    consumerOf(
      runtime,
      ERASURE_CONSUMERS.deletionDue,
      CONSUMED_EVENT_TYPES.USER_DELETION_DUE,
      onDeletionDue,
    ),
    consumerOf(
      runtime,
      ERASURE_CONSUMERS.erasureRequested,
      CONSUMED_EVENT_TYPES.ACCOUNT_ERASURE_REQUESTED,
      onErasureRequested,
    ),
    consumerOf(
      runtime,
      ERASURE_CONSUMERS.cleared,
      CONSUMED_EVENT_TYPES.TRUST_RISK_DELETION_CLEARED,
      onCleared,
    ),
    consumerOf(
      runtime,
      ERASURE_CONSUMERS.vetoed,
      CONSUMED_EVENT_TYPES.TRUST_RISK_DELETION_VETOED,
      onVetoed,
    ),
  ]);
}
