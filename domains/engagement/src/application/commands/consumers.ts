import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import {
  type ConsumerEffect,
  type EventConsumer,
  defineEventConsumer,
} from '@fixora/platform-idempotency';
import { runWithContext } from '@fixora/platform-observability';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import { ENGAGEMENT_TEMPLATE_NOT_CONFIGURED } from '../../domain/errors/engagement-application-errors.js';
import { ENGAGEMENT_REVIEW_ALREADY_REQUESTED } from '../../domain/errors/engagement-errors.js';
import { catalogueEntry, promotionalEntryOf } from '../../domain/value-objects/catalogue.js';
import { isCode, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { derivedOperationId } from '../../domain/value-objects/operation-ids.js';
import { isDeliveryChannel } from '../../domain/value-objects/vocabulary.js';
import { canReadInApp } from './delivery-facts.js';
import { createNotificationCommand, queueNotificationCommand } from './notification-commands.js';
import { attributeReferralCommand } from './referral-commands.js';
import { requestReviewCommand } from './review-commands.js';
import type { EngagementRuntime } from './runtime.js';

/**
 * The Engagement consumers of the notice events and of the preference projection (FIX-ENG-004 plan
 * section 4, D-6, D-7; specification section 10 and its amendment of 2026-11-25; ADR-0011 T3, E1,
 * S4, S6). Each runs inside `consumeOnce` in the runner's transaction, as its OWN registered consumer
 * actor (ADR-0012 R4), and writes only `engagement` rows through this domain's own commands and
 * repositories (plus the platform audit row and the outbox). It reads other domains only through the
 * declared ports on the decision pool: a failed read is retried, never a pass.
 *
 * A notice is created in the consumer's own transaction, after the producer's commit (invariant 3):
 * nothing here can roll back or change the fact that triggered it. One event gives one notice (the
 * source-event key of `createNotificationForEvent`, beside the platform marker); a notice about a
 * company is one for each of its administrators. Only the OD-W7-18 option A catalogue is used: in-app,
 * the record's own person or those administrators, no email, no marketing.
 */

export const NOTICE_CONSUMERS = Object.freeze({
  DIAGNOSTIC_RESULT_READY: 'engagement.diagnostic-result-ready',
  TECHNICIAN_ASSIGNED: 'engagement.technician-assigned',
  APPOINTMENT_SCHEDULED: 'engagement.appointment-scheduled',
  SCOPE_CHANGE_REQUESTED: 'engagement.scope-change-requested',
  WORK_COMPLETED: 'engagement.work-completed',
  PRIVACY_EXPORT_READY: 'engagement.privacy-export-ready',
  REQUEST_CLOSED_BEFORE_WORK: 'engagement.request-closed-before-work',
  HOMEOWNER_QUESTION_ASKED: 'engagement.homeowner-question-asked',
  PAYEE_SETUP_REQUESTED: 'engagement.payee-setup-requested',
} as const);
export const PREFERENCE_CHANGED_CONSUMER = 'engagement.preference-changed';

/** The audit action of a consumer's refusal a person must look at (OD-W7-19 option A). */
export const CONSUMER_NEEDS_PERSON_ACTION = 'engagement.consumer.needs-person';

type NoticeType = keyof typeof NOTICE_CONSUMERS;

interface NoticeSpec {
  readonly type: NoticeType;
  /** The payload field holding the related record of the catalogue entry. */
  readonly related: string;
  /**
   * The record's own person, `null` for an unknown record, `NOBODY` when nobody needs the notice, or a list:
   * each of a company's administrators. A rejection is retried.
   */
  readonly recipient: (
    runtime: EngagementRuntime,
    payload: Readonly<Record<string, unknown>>,
  ) => Promise<string | null | typeof NOBODY | readonly string[]>;
}

/** A known record about which nobody has to be told any more: no notice, and no work for a person. */
const NOBODY = Symbol('nobody');

const lower = (value: unknown): unknown =>
  typeof value === 'string' ? value.toLowerCase() : value;

function uuidOf(name: string, payload: Readonly<Record<string, unknown>>, field: string): string {
  const id = lower(payload[field]);
  if (!isUuid(id)) throw new TypeError(`${name}: ${field} is not a uuid`);
  return id;
}

function recipients(runtime: EngagementRuntime) {
  // absent: every consumer that needs a recipient fails and is retried (S6), never "nobody"
  if (runtime.recipients === undefined) {
    throw new TypeError('engagement consumers: the recipient ports are not composed');
  }
  return runtime.recipients;
}

const requesterOf =
  (field: string) => (runtime: EngagementRuntime, p: Readonly<Record<string, unknown>>) =>
    recipients(runtime).serviceRequestRequester(uuidOf(field, p, field));

const SPECS: readonly NoticeSpec[] = Object.freeze([
  {
    type: 'DIAGNOSTIC_RESULT_READY',
    related: 'diagnostic_case_id',
    recipient: (runtime, p) =>
      recipients(runtime).diagnosticCaseOwner(uuidOf('case', p, 'diagnostic_case_id')),
  },
  {
    type: 'TECHNICIAN_ASSIGNED',
    related: 'service_request_id',
    recipient: requesterOf('service_request_id'),
  },
  {
    type: 'APPOINTMENT_SCHEDULED',
    related: 'appointment_id',
    recipient: requesterOf('service_request_id'),
  },
  {
    // Part B: the event names only the work order, whose request names the homeowner
    type: 'SCOPE_CHANGE_REQUESTED',
    related: 'work_order_id',
    recipient: async (runtime, p) => {
      const ports = recipients(runtime);
      const request = await ports.workOrderServiceRequest(uuidOf('work order', p, 'work_order_id'));
      return request === null ? null : ports.serviceRequestRequester(request);
    },
  },
  {
    type: 'WORK_COMPLETED',
    related: 'work_order_id',
    recipient: requesterOf('service_request_id'),
  },
  {
    type: 'PRIVACY_EXPORT_READY',
    related: 'export_id',
    recipient: (_runtime, p) => Promise.resolve(uuidOf('export', p, 'user_id')),
  },
  {
    // G-FUL-002-1, Q7a: the notice is about the closed request; its wording never says what follows
    type: 'REQUEST_CLOSED_BEFORE_WORK',
    related: 'service_request_id',
    recipient: requesterOf('service_request_id'),
  },
  {
    // G-ID-009-4, part 2: the question itself is only on the page of the request. Only the person who
    // made the request can answer it, and only while it is open and they still have the home (P-6)
    type: 'HOMEOWNER_QUESTION_ASKED',
    related: 'service_request_id',
    recipient: async (runtime, p) => {
      const answerer = await recipients(runtime).homeownerQuestionAnswerer(
        uuidOf('request', p, 'service_request_id'),
      );
      return answerer === null ? null : (answerer.userId ?? NOBODY);
    },
  },
  {
    // FIX-CON-013 Part 3: whoever administers the company when the notice is written, the asker included
    type: 'PAYEE_SETUP_REQUESTED',
    related: 'payee_organization_id',
    recipient: (runtime, p) =>
      recipients(runtime).companyAdministrators(uuidOf('company', p, 'payee_organization_id')),
  },
] satisfies NoticeSpec[]);

function eventIdOf(name: string, event: EventEnvelope): string {
  const id = lower(event.event_id);
  if (!isUuid(id)) throw new TypeError(`${name}: the event id is not a uuid`);
  return id;
}

function payloadOf(name: string, event: EventEnvelope): Readonly<Record<string, unknown>> {
  if (!isRecord(event.payload)) throw new TypeError(`${name}: the payload is not an object`);
  return event.payload;
}

function logged(
  runtime: EngagementRuntime,
  consumer: string,
  outcome: string,
  fields: Readonly<Record<string, string>> = {},
): void {
  try {
    runtime.logger.info('engagement consumer', { consumer, outcome, ...fields });
  } catch {
    // telemetry never fails the work
  }
}

/**
 * One audit row per event for a refusal a person must look at (OD-W7-19 option A), held by an
 * operation key derived from the consumer and the event, so a redelivery without the platform marker
 * writes no second row. The key lives in the Notification key space under a uuid derived from the
 * event (no notice exists; a new aggregate type would widen the table's CHECK).
 */
async function recordNeedsPerson(
  runtime: EngagementRuntime,
  tx: Transaction,
  name: string,
  event: EventEnvelope,
  eventId: string,
  reason: string,
  /** FIX-ENG-007 D-3: one row per event and channel when a channel has no template. */
  part?: string,
  /** FIX-CON-013 Part 3: how many people the refusal is about; never who. */
  people?: number,
): Promise<ConsumerEffect> {
  const { recorded } = await runtime.operations.recordOperation(
    tx,
    { type: 'Notification', id: derivedOperationId(name, eventId, 'subject') },
    part === undefined
      ? derivedOperationId(name, eventId, 'needs-person')
      : derivedOperationId(name, eventId, 'needs-person', part),
    'RecordConsumerNeedsPerson',
  );
  if (recorded) {
    await runtime.audit(tx, {
      actor: { type: 'system', id: actorIdOf(runtime, name) },
      action: CONSUMER_NEEDS_PERSON_ACTION,
      resource: { type: 'event', id: eventId },
      reason,
      after: {
        consumer: name,
        event_type: event.event_type,
        ...(part === undefined ? {} : { channel: part }),
        ...(people === undefined ? {} : { people }),
      },
    });
    try {
      runtime.logger.warn('engagement consumer needs a person', { consumer: name, reason });
    } catch {
      // telemetry never fails the work
    }
  }
  return 'skipped';
}

/** The registered actor id of a consumer or job (ADR-0012 R4), or a `TypeError`. */
export function actorIdOf(runtime: EngagementRuntime, key: string): string {
  const entry = runtime.systemActors.entries.find((e) => e.key === key);
  if (entry === undefined) throw new TypeError(`${key}: no registered system actor`);
  return entry.actor_id;
}

async function onNoticeEvent(
  runtime: EngagementRuntime,
  tx: Transaction,
  event: EventEnvelope,
  spec: NoticeSpec,
): Promise<ConsumerEffect> {
  const name = NOTICE_CONSUMERS[spec.type];
  const eventId = eventIdOf(name, event);
  const payload = payloadOf(name, event);
  const relatedId = uuidOf(name, payload, spec.related);
  const entry = catalogueEntry(spec.type);
  if (entry === undefined) throw new TypeError(`${name}: ${spec.type} is not in the catalogue`);
  const actor = { type: 'system' as const, id: actorIdOf(runtime, name) };
  // D-7: the record's own person; a rejection propagates (the delivery retries)
  const found = await spec.recipient(runtime, payload);
  if (found === NOBODY) {
    logged(runtime, name, 'skipped', { reason: 'NOTHING_TO_ANSWER' });
    return 'skipped';
  }
  const several = Array.isArray(found);
  const people = (several ? (found as readonly unknown[]) : [found]).map(lower);
  if (several && people.length === 0) {
    // somebody asked, and the company has nobody who can be told
    return recordNeedsPerson(runtime, tx, name, event, eventId, 'NO_ADMINISTRATOR');
  }
  let effect: ConsumerEffect = 'skipped';
  let cannotRead = 0;
  for (const recipient of people) {
    if (recipient === null)
      return recordNeedsPerson(runtime, tx, name, event, eventId, 'RECORD_UNKNOWN');
    if (!isUuid(recipient)) throw new TypeError(`${name}: the recipient port answered no uuid`);
    // review M-3: nothing personal is written for a person whose erasure is cleared or done
    if (await runtime.erasures.isErasureUnderway(tx, recipient)) {
      logged(runtime, name, 'skipped', { reason: 'ERASURE_UNDERWAY' });
      continue;
    }
    // D-6: only for a person who can read in-app notices now; the preference is the send's recheck
    if (
      !(await canReadInApp(runtime.contactFacts, recipient, entry.topic, {
        logger: runtime.logger,
        operation: name,
      }))
    ) {
      logged(runtime, name, 'skipped', { reason: 'RECIPIENT_CANNOT_READ' });
      cannotRead += 1;
      continue;
    }
    let created;
    try {
      created = await createNotificationCommand(runtime, tx, {
        actor,
        recipientUserId: recipient,
        notificationType: entry.notificationType,
        channel: 'IN_APP',
        relatedRecordId: relatedId,
        sourceEventId: eventId,
      });
    } catch (error) {
      // a decided refusal no redelivery changes: recorded for a person, never looped on; it is
      // refused before any write, so the transaction is usable (a refusal with a database cause is not)
      if (
        isAppError(error) &&
        error.cause === undefined &&
        error.code === ENGAGEMENT_TEMPLATE_NOT_CONFIGURED.code
      ) {
        return recordNeedsPerson(runtime, tx, name, event, eventId, error.code);
      }
      throw error;
    }
    if (created.outcome !== 'created') {
      logged(runtime, name, 'skipped', { notification_id: created.aggregateId });
      continue;
    }
    await queueNotificationCommand(runtime, tx, {
      actor,
      operationId: several
        ? derivedOperationId(name, eventId, 'queue', recipient)
        : derivedOperationId(name, eventId, 'queue'),
      notificationId: created.aggregateId,
    });
    logged(runtime, name, 'applied', { notification_id: created.aggregateId });
    effect = 'applied';
  }
  // FIX-CON-013 Part 3: an administrator who cannot open notices is not skipped in silence
  if (several && cannotRead > 0) {
    await recordNeedsPerson(
      runtime,
      tx,
      name,
      event,
      eventId,
      'RECIPIENT_CANNOT_READ',
      undefined,
      cannotRead,
    );
  }
  return effect;
}

/** Customer & Identity's channel keys (migration 0006) in Engagement's vocabulary. */
const CHANNEL_OF_KEY: Readonly<Record<string, string>> = Object.freeze({
  in_app: 'IN_APP',
  email: 'EMAIL',
});

/**
 * `COMMUNICATION_PREFERENCE_CHANGED` -> the projection (FIX-ENG-001 D-8; invariant 1): only a strictly
 * newer change applies (`source_occurred_at` is the event's own instant), so a late or replayed event
 * never overwrites a newer one. The projection never decides a send: every send reads the preference
 * live from Customer & Identity. A channel Engagement does not deliver on is not projected.
 */
async function onPreferenceChanged(
  runtime: EngagementRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = PREFERENCE_CHANGED_CONSUMER;
  const payload = payloadOf(name, event);
  const userId = uuidOf(name, payload, 'user_id');
  // review M-3: a late preference event never brings back a projection the erasure removed
  if (await runtime.erasures.isErasureUnderway(tx, userId)) {
    logged(runtime, name, 'skipped', { reason: 'ERASURE_UNDERWAY' });
    return 'skipped';
  }
  const channel = CHANNEL_OF_KEY[typeof payload.channel === 'string' ? payload.channel : ''];
  if (channel === undefined || !isDeliveryChannel(channel)) {
    logged(runtime, name, 'skipped', { reason: 'CHANNEL_NOT_DELIVERED' });
    return 'skipped';
  }
  const occurredAt = new Date(
    typeof event.occurred_at === 'string' ? event.occurred_at : Number.NaN,
  );
  if (
    typeof payload.topic !== 'string' ||
    typeof payload.enabled !== 'boolean' ||
    !Number.isFinite(occurredAt.getTime())
  ) {
    throw new TypeError(`${name}: the payload is invalid`);
  }
  const { applied } = await runtime.projection.projectPreference(tx, {
    userId,
    channel,
    topic: payload.topic,
    enabled: payload.enabled,
    sourceOccurredAt: occurredAt,
  });
  logged(runtime, name, applied ? 'applied' : 'skipped');
  return applied ? 'applied' : 'skipped';
}

/**
 * `CUSTOMER_SIGNED_OFF` -> `RequestReview` (FIX-HO-014 Part 4, plan P4-1; OD-W7-06 option A: "one
 * request after sign-off"). The specification's `RequestReview` job, run on the sign-off fact: the
 * person asked is the work order's request creator, read through the same ports as the
 * `SCOPE_CHANGE_REQUESTED` notice (never the event's signer, who may be a person at Fixora recording
 * the sign-off on the homeowner's instruction, OD-W5-09). One request per work order: a replay is
 * `unchanged`; an unknown record, or a request already held for someone else, is recorded for a
 * person (OD-W7-19 option A) and never looped on. Nothing personal is written for a person whose
 * erasure is under way.
 */
export const REVIEW_REQUEST_CONSUMER = 'engagement.customer-signed-off';

async function onCustomerSignedOff(
  runtime: EngagementRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = REVIEW_REQUEST_CONSUMER;
  const eventId = eventIdOf(name, event);
  const payload = payloadOf(name, event);
  const workOrderId = uuidOf(name, payload, 'work_order_id');
  const ports = recipients(runtime);
  // a rejection propagates (the delivery retries), never "nobody"
  const request = await ports.workOrderServiceRequest(workOrderId);
  const requester = request === null ? null : lower(await ports.serviceRequestRequester(request));
  if (requester === null) {
    return recordNeedsPerson(runtime, tx, name, event, eventId, 'RECORD_UNKNOWN');
  }
  if (!isUuid(requester)) throw new TypeError(`${name}: the recipient port answered no uuid`);
  if (await runtime.erasures.isErasureUnderway(tx, requester)) {
    logged(runtime, name, 'skipped', { reason: 'ERASURE_UNDERWAY' });
    return 'skipped';
  }
  let result;
  try {
    result = await requestReviewCommand(runtime, tx, {
      actor: { type: 'system', id: actorIdOf(runtime, name) },
      workOrderId,
      requestedOfUserId: requester,
    });
  } catch (error) {
    // refused after a read only, so the transaction is usable; no redelivery changes it
    if (
      isAppError(error) &&
      error.cause === undefined &&
      error.code === ENGAGEMENT_REVIEW_ALREADY_REQUESTED.code
    ) {
      return recordNeedsPerson(runtime, tx, name, event, eventId, error.code);
    }
    throw error;
  }
  const applied = result.outcome === 'created';
  logged(runtime, name, applied ? 'applied' : 'skipped', { review_id: result.aggregateId });
  return applied ? 'applied' : 'skipped';
}

/**
 * `USER_REGISTERED` -> the attribution of a sign-up to a referral (FIX-ENG-008 plan D-7; OD-W9-09
 * option B). A sign-up with no reference is settled without a read. Otherwise `AttributeReferral`
 * decides: an unknown or malformed reference, the referrer's own, a person or an event already
 * attributed and a person under erasure change nothing and fail nothing, so no reference, however
 * it was made, can leave this event retrying or tell anyone whether a reference exists (the
 * sign-up was answered before this ran). The log line carries the closed outcome code only:
 * never the reference, the referral or the person. The attribution runs under a correlation of
 * its own and every event answers the runner `applied`, so no audit row or log line of it can be
 * joined to the sign-up's own records (review M1).
 */
export const REFERRAL_ATTRIBUTION_CONSUMER = 'engagement.user-registered';

async function onUserRegistered(
  runtime: EngagementRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = REFERRAL_ATTRIBUTION_CONSUMER;
  const eventId = eventIdOf(name, event);
  const payload = payloadOf(name, event);
  const referredUserId = uuidOf(name, payload, 'user_id');
  // one effect for every event, so the runner's line (which names the event, and so the person)
  // never tells a referred sign-up from any other (review M1)
  if (!Object.hasOwn(payload, 'referral_reference')) return 'applied';
  const occurredAt = new Date(event.occurred_at);
  if (Number.isNaN(occurredAt.getTime())) {
    throw new TypeError(`${name}: occurred_at is not an instant`);
  }
  // The attribution runs as a journey of its own: under the event's correlation its audit row and
  // log line would be joinable to the sign-up's own audit row, which names the new person (review
  // M1; OD-W9-09 option B). A fresh correlation and no causation: nothing here leads back.
  await runWithContext({ correlation_id: randomUUID() }, async () => {
    const { outcome } = await attributeReferralCommand(runtime, tx, {
      actor: { type: 'system', id: actorIdOf(runtime, name) },
      reference: payload.referral_reference,
      referredUserId,
      sourceEventId: eventId,
      attributedAt: occurredAt,
    });
    logged(runtime, name, outcome === 'ATTRIBUTED' ? 'applied' : 'skipped', { reason: outcome });
  });
  return 'applied';
}

/**
 * `CAMPAIGN_SEND_REQUESTED` -> promotional notices (FIX-ENG-007 plan D-3; the interface agreed with
 * FIX-GROW-004 Part A, I-1). One send per campaign recipient whatever the event; for each channel of
 * the promotional catalogue entry with a current promotional template version, one notice created
 * and queued. **No consent or preference is read here**: every check is the delivery recheck
 * (D-4), so each notice ends in an outcome Growth can read. In order:
 * 1. a person whose erasure is cleared or done: skipped (FIX-ENG-004 review M-3);
 * 2. a campaign type Engagement does not map: recorded for a person (`CAMPAIGN_TYPE_UNKNOWN`);
 * 3. no channel with a template: recorded for a person (`TEMPLATE_NOT_CONFIGURED`), nothing written;
 * 4. the send row, idempotent on the recipient: an existing one ends the handler (a second event
 *    for the same recipient creates nothing);
 * 5. the notices, each under the event's source key; a channel with no template gets no notice
 *    and one needs-person row for that channel.
 * Duplicate, concurrent and marker-less deliveries change nothing after the first.
 */
export const CAMPAIGN_SEND_CONSUMER = 'engagement.campaign-send-requested';

/** The audit action of a recorded send request (FIX-ENG-007 plan section 8). */
export const PROMOTIONAL_REQUEST_RECORDED_ACTION = 'engagement.promotional.request-recorded';

async function onCampaignSendRequested(
  runtime: EngagementRuntime,
  tx: Transaction,
  event: EventEnvelope,
): Promise<ConsumerEffect> {
  const name = CAMPAIGN_SEND_CONSUMER;
  const eventId = eventIdOf(name, event);
  const payload = payloadOf(name, event);
  const campaignRecipientId = uuidOf(name, payload, 'campaign_recipient_id');
  const campaignId = uuidOf(name, payload, 'campaign_id');
  const campaignRunId = uuidOf(name, payload, 'campaign_run_id');
  const recipient = uuidOf(name, payload, 'recipient_user_id');
  const campaignType = payload.campaign_type;
  if (!isCode(campaignType)) throw new TypeError(`${name}: campaign_type is not a code`);
  const actor = { type: 'system' as const, id: actorIdOf(runtime, name) };
  if (await runtime.erasures.isErasureUnderway(tx, recipient)) {
    logged(runtime, name, 'skipped', { reason: 'ERASURE_UNDERWAY' });
    return 'skipped';
  }
  const entry = promotionalEntryOf(campaignType);
  if (entry === undefined) {
    return recordNeedsPerson(runtime, tx, name, event, eventId, 'CAMPAIGN_TYPE_UNKNOWN');
  }
  // the channels with a current promotional template version (invariant 4)
  const configured = [];
  const missing = [];
  for (const channel of entry.channels) {
    const template = await runtime.templates.findTemplate(tx, entry.templateKey, channel);
    const versions =
      template === undefined ? [] : await runtime.templates.listTemplateVersions(tx, template.id);
    if (template?.messageClass === 'PROMOTIONAL' && versions.length > 0) configured.push(channel);
    else missing.push(channel);
  }
  if (configured.length === 0) {
    return recordNeedsPerson(
      runtime,
      tx,
      name,
      event,
      eventId,
      ENGAGEMENT_TEMPLATE_NOT_CONFIGURED.code,
    );
  }
  const { created, send } = await runtime.promotionalSends.recordSend(tx, {
    campaignRecipientId,
    sourceEventId: eventId,
    campaignId,
    campaignRunId,
    recipientUserId: recipient,
    campaignType: entry.campaignType,
  });
  if (!created) {
    logged(runtime, name, 'skipped', { reason: 'ALREADY_REQUESTED' });
    return 'skipped';
  }
  for (const channel of missing) {
    await recordNeedsPerson(
      runtime,
      tx,
      name,
      event,
      eventId,
      ENGAGEMENT_TEMPLATE_NOT_CONFIGURED.code,
      channel,
    );
  }
  for (const channel of configured) {
    const notice = await createNotificationCommand(runtime, tx, {
      actor,
      recipientUserId: recipient,
      notificationType: entry.notificationType,
      channel,
      relatedRecordId: campaignRecipientId,
      sourceEventId: eventId,
    });
    if (notice.outcome === 'created') {
      await queueNotificationCommand(runtime, tx, {
        actor,
        operationId: derivedOperationId(name, eventId, 'queue', channel),
        notificationId: notice.aggregateId,
      });
    }
  }
  await runtime.audit(tx, {
    actor,
    action: PROMOTIONAL_REQUEST_RECORDED_ACTION,
    resource: { type: 'promotional_send', id: send.id },
    after: { campaign_type: entry.campaignType, channels: configured.join(',') },
  });
  logged(runtime, name, 'applied', { promotional_send_id: send.id });
  return 'applied';
}

export function createEngagementConsumers(runtime: EngagementRuntime): readonly EventConsumer[] {
  const notices = SPECS.map((spec) =>
    defineEventConsumer({
      name: NOTICE_CONSUMERS[spec.type],
      eventType: CONSUMED_EVENT_TYPES[spec.type],
      versions: [1],
      handle: (tx, event) => onNoticeEvent(runtime, tx, event, spec),
    }),
  );
  return Object.freeze([
    ...notices,
    defineEventConsumer({
      name: PREFERENCE_CHANGED_CONSUMER,
      eventType: CONSUMED_EVENT_TYPES.COMMUNICATION_PREFERENCE_CHANGED,
      versions: [1],
      handle: (tx, event) => onPreferenceChanged(runtime, tx, event),
    }),
    defineEventConsumer({
      name: REVIEW_REQUEST_CONSUMER,
      eventType: CONSUMED_EVENT_TYPES.CUSTOMER_SIGNED_OFF,
      versions: [1],
      handle: (tx, event) => onCustomerSignedOff(runtime, tx, event),
    }),
    defineEventConsumer({
      name: CAMPAIGN_SEND_CONSUMER,
      eventType: CONSUMED_EVENT_TYPES.CAMPAIGN_SEND_REQUESTED,
      versions: [1],
      handle: (tx, event) => onCampaignSendRequested(runtime, tx, event),
    }),
    defineEventConsumer({
      name: REFERRAL_ATTRIBUTION_CONSUMER,
      eventType: CONSUMED_EVENT_TYPES.USER_REGISTERED,
      // version 1 carries no reference: accepted and skipped, so a row written before the change
      // is settled and never parked
      versions: [1, 2],
      handle: (tx, event) => onUserRegistered(runtime, tx, event),
    }),
  ]);
}
