import type {
  CampaignCreatedPayloadV1,
  CampaignRecipientEligiblePayloadV1,
  CampaignRecipientSuppressedPayloadV1,
  CampaignRunFailedPayloadV1,
  CampaignRunFailureCodeV1,
  CampaignRunStartedPayloadV1,
  CampaignScheduledPayloadV1,
  CampaignSendRequestedPayloadV1,
  CampaignSuppressionReasonV1,
} from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import type { Outbox, OutboxEventInput } from '@fixora/platform-outbox';

import {
  CAMPAIGN_CREATED,
  CAMPAIGN_RECIPIENT_ELIGIBLE,
  CAMPAIGN_RECIPIENT_SUPPRESSED,
  CAMPAIGN_RUN_FAILED,
  CAMPAIGN_RUN_STARTED,
  CAMPAIGN_SCHEDULED,
  CAMPAIGN_SEND_REQUESTED,
  GROWTH_EVENT_AGGREGATES,
  GROWTH_PRODUCER,
  type GrowthEventIdentity,
} from '../../contracts/events.js';
import type { Campaign, CampaignRecipient, CampaignRun } from '../../domain/aggregates/model.js';
import { RUN_FAILURE_CODES, isOpenRun } from '../../domain/state-machines/common.js';
import {
  assertNoDeliveryDetail,
  sendRequestFor,
} from '../../domain/state-machines/invariant-rules.js';
import { SUPPRESSION_REASONS } from '../../domain/state-machines/recipient-facts.js';
import {
  CAMPAIGN_OPERATIONS,
  RECIPIENT_OPERATIONS,
} from '../../domain/state-machines/transitions.js';

/**
 * The outbox inputs of the six Growth events (FIX-GROW-004 Part A plan section 3, D-1 to D-4), built
 * from the rows as the repositories saved them, inside the transaction of the state change. Pure
 * builders (no clock, no I/O) and one writer: the outbox mints `event_id` and `recorded_at`, takes
 * the correlation (and, inside a consumer, the causation) from the unit of work and validates the
 * whole envelope against the registered schema before any statement (FIX-EVT-002). A failing append
 * is never caught, so the state change rolls back with it. Payloads carry identifiers, closed codes
 * and instants: never a contact address, a consent or preference snapshot, a channel, a template,
 * wording, quiet hours, a frequency figure, a segment value or a display name (invariant 1; every
 * payload passes `assertNoDeliveryDetail`). A builder refuses a row that does not show the fact its
 * event announces (a `TypeError`: the command fails closed and rolls back).
 */

/** Who the event names as its actor: the command's actor (a staff user or a registered system actor). */
export interface EventActor {
  readonly type: 'user' | 'system';
  readonly id: string;
}

/** The saved rows a record's event is built from; a builder reads only what it names. */
export interface EventFacts {
  readonly campaign?: Campaign;
  readonly run?: CampaignRun;
  readonly recipient?: CampaignRecipient;
  /** `ScheduleCampaign`: the approval instant as recorded (`approved_at`). */
  readonly approvedAt?: Date | null;
  /** The run-failure pause (FIX-GROW-006): the closed code the job paused with. */
  readonly failureCode?: string;
}

/** A record the writer is handed: the aggregate and the operation that changed it. */
export interface EventRecord {
  readonly aggregate: string;
  readonly operation: string;
}

export const NO_EVENT = 'NO_EVENT';
/** A record whose event the requirement that decides it must choose (the operation always refuses). */
export const UNDECIDED_EVENT = 'UNDECIDED';

/**
 * Every record the Growth commands produce, and the event it announces (D-2). A record absent from
 * the table is a `TypeError`, so a new operation cannot ship without deciding its event.
 */
export const EVENT_OF_RECORD: Readonly<Record<string, string>> = Object.freeze({
  // a creation is not a machine move: CreateCampaign hands this record over
  'Campaign:createCampaign': CAMPAIGN_CREATED.constant,
  // section 9 names no validated, paused, completed or cancelled event, and none is invented
  'Campaign:validateCampaign': NO_EVENT,
  'Campaign:approveCampaign': CAMPAIGN_SCHEDULED.constant,
  'Campaign:startCampaignRun': CAMPAIGN_RUN_STARTED.constant,
  // a staff pause announces nothing; a job's pause on a terminal failure is its own record
  'Campaign:pauseCampaign': NO_EVENT,
  // FIX-GROW-006: the Operations case intake opens a case about the run
  'Campaign:pauseCampaignOnRunFailure': CAMPAIGN_RUN_FAILED.constant,
  'Campaign:completeCampaign': NO_EVENT,
  'Campaign:cancelCampaign': NO_EVENT,
  'CampaignRecipient:markEligible': CAMPAIGN_RECIPIENT_ELIGIBLE.constant,
  // section 9 names no ineligible event
  'CampaignRecipient:markIneligible': NO_EVENT,
  'CampaignRecipient:suppressRecipient': CAMPAIGN_RECIPIENT_SUPPRESSED.constant,
  'CampaignRecipient:requestSend': CAMPAIGN_SEND_REQUESTED.constant,
  // Part B (FIX-ENG-007 I-2): section 9 names no sent or failed event; Part B decides
  'CampaignRecipient:recordSent': NO_EVENT,
  'CampaignRecipient:recordSendFailure': NO_EVENT,
  // OD-W9-10 A (facts only): CAMPAIGN_CONVERTED stays pending; the command always refuses
  'CampaignRecipient:recordConversion': UNDECIDED_EVENT,
});

/** Every operation the table must hold: the two machines' and the creation. */
export const RECORDED_OPERATIONS: readonly string[] = Object.freeze([
  'Campaign:createCampaign',
  ...CAMPAIGN_OPERATIONS.map((o) => `Campaign:${o}`),
  // FIX-GROW-006: the system path of the pause, a record of its own
  'Campaign:pauseCampaignOnRunFailure',
  ...RECIPIENT_OPERATIONS.map((o) => `CampaignRecipient:${o}`),
]);

function refuse(identity: GrowthEventIdentity, what: string): never {
  throw new TypeError(`${identity.constant}: ${what}`);
}

const iso = (value: Date): string => value.toISOString();

function envelope(
  actor: EventActor,
  identity: GrowthEventIdentity,
  aggregate: { readonly type: string; readonly id: string },
  occurredAt: Date,
  payload: object,
): OutboxEventInput {
  // invariant 1, on every payload: no key naming a delivery detail ever leaves Growth
  assertNoDeliveryDetail(payload);
  return Object.freeze({
    event_type: identity.eventType,
    event_version: identity.version,
    producer: GROWTH_PRODUCER,
    aggregate_type: aggregate.type,
    aggregate_id: aggregate.id,
    occurred_at: occurredAt,
    actor_type: actor.type,
    actor_id: actor.id,
    market_id: null,
    causation_id: null,
    payload: Object.freeze({ ...payload }),
  });
}

const need = <T>(identity: GrowthEventIdentity, value: T | undefined | null, what: string): T =>
  value ?? refuse(identity, `the ${what} is not given`);

const campaignAggregate = (c: Campaign) => ({ type: GROWTH_EVENT_AGGREGATES.campaign, id: c.id });
const recipientAggregate = (r: CampaignRecipient) => ({
  type: GROWTH_EVENT_AGGREGATES.recipient,
  id: r.id,
});

export function campaignCreatedEvent(actor: EventActor, campaign: Campaign): OutboxEventInput {
  const payload: CampaignCreatedPayloadV1 = {
    campaign_id: campaign.id,
    campaign_type: campaign.campaignType,
    created_at: iso(campaign.createdAt),
  };
  return envelope(
    actor,
    CAMPAIGN_CREATED,
    campaignAggregate(campaign),
    campaign.createdAt,
    payload,
  );
}

export function campaignScheduledEvent(
  actor: EventActor,
  campaign: Campaign,
  run: CampaignRun,
  approvedAt: Date,
): OutboxEventInput {
  if (campaign.state !== 'SCHEDULED') refuse(CAMPAIGN_SCHEDULED, 'the campaign is not SCHEDULED');
  if (run.campaignId !== campaign.id) refuse(CAMPAIGN_SCHEDULED, "the run is not the campaign's");
  const payload: CampaignScheduledPayloadV1 = {
    campaign_id: campaign.id,
    campaign_type: campaign.campaignType,
    campaign_version_id: run.campaignVersionId,
    campaign_run_id: run.id,
    scheduled_for: iso(run.scheduledFor),
    approved_at: iso(approvedAt),
  };
  return envelope(actor, CAMPAIGN_SCHEDULED, campaignAggregate(campaign), approvedAt, payload);
}

export function campaignRunStartedEvent(
  actor: EventActor,
  campaign: Campaign,
  run: CampaignRun,
): OutboxEventInput {
  if (campaign.state !== 'RUNNING') refuse(CAMPAIGN_RUN_STARTED, 'the campaign is not RUNNING');
  if (run.campaignId !== campaign.id) refuse(CAMPAIGN_RUN_STARTED, "the run is not the campaign's");
  const startedAt = need(CAMPAIGN_RUN_STARTED, run.startedAt, 'run start');
  const payload: CampaignRunStartedPayloadV1 = {
    campaign_id: campaign.id,
    campaign_type: campaign.campaignType,
    campaign_version_id: run.campaignVersionId,
    campaign_run_id: run.id,
    started_at: iso(startedAt),
  };
  return envelope(actor, CAMPAIGN_RUN_STARTED, campaignAggregate(campaign), startedAt, payload);
}

/**
 * FIX-GROW-006: the run a job paused on a terminal failure. The campaign is `PAUSED` (the cause is
 * the record's: only the system path of the pause hands this record over), the run is its open
 * one, and the instant is the pause as recorded.
 */
export function campaignRunFailedEvent(
  actor: EventActor,
  campaign: Campaign,
  run: CampaignRun,
  failureCode: string,
): OutboxEventInput {
  if (actor.type !== 'system') refuse(CAMPAIGN_RUN_FAILED, 'only a job announces a failed run');
  if (campaign.state !== 'PAUSED') refuse(CAMPAIGN_RUN_FAILED, 'the campaign is not PAUSED');
  if (run.campaignId !== campaign.id) refuse(CAMPAIGN_RUN_FAILED, "the run is not the campaign's");
  if (!isOpenRun(run)) refuse(CAMPAIGN_RUN_FAILED, 'the run is not open');
  if (!(RUN_FAILURE_CODES as readonly string[]).includes(failureCode)) {
    refuse(CAMPAIGN_RUN_FAILED, 'a closed run-failure code is required');
  }
  const payload: CampaignRunFailedPayloadV1 = {
    campaign_id: campaign.id,
    campaign_type: campaign.campaignType,
    campaign_version_id: run.campaignVersionId,
    campaign_run_id: run.id,
    failure_code: failureCode as CampaignRunFailureCodeV1,
    failed_at: iso(campaign.stateChangedAt),
  };
  return envelope(
    actor,
    CAMPAIGN_RUN_FAILED,
    campaignAggregate(campaign),
    campaign.stateChangedAt,
    payload,
  );
}

function assertRecipientOfRun(
  identity: GrowthEventIdentity,
  recipient: CampaignRecipient,
  run: CampaignRun,
): void {
  if (recipient.campaignRunId !== run.id) refuse(identity, "the run is not the recipient's");
}

export function recipientEligibleEvent(
  actor: EventActor,
  recipient: CampaignRecipient,
  run: CampaignRun,
): OutboxEventInput {
  assertRecipientOfRun(CAMPAIGN_RECIPIENT_ELIGIBLE, recipient, run);
  if (recipient.state !== 'ELIGIBLE') {
    refuse(CAMPAIGN_RECIPIENT_ELIGIBLE, 'the recipient is not ELIGIBLE');
  }
  const payload: CampaignRecipientEligiblePayloadV1 = {
    campaign_recipient_id: recipient.id,
    campaign_id: run.campaignId,
    campaign_run_id: run.id,
    eligible_at: iso(recipient.stateChangedAt),
  };
  return envelope(
    actor,
    CAMPAIGN_RECIPIENT_ELIGIBLE,
    recipientAggregate(recipient),
    recipient.stateChangedAt,
    payload,
  );
}

const isSuppressionReason = (value: unknown): value is CampaignSuppressionReasonV1 =>
  (SUPPRESSION_REASONS as readonly unknown[]).includes(value);

export function recipientSuppressedEvent(
  actor: EventActor,
  recipient: CampaignRecipient,
  run: CampaignRun,
): OutboxEventInput {
  assertRecipientOfRun(CAMPAIGN_RECIPIENT_SUPPRESSED, recipient, run);
  if (recipient.state !== 'SUPPRESSED' || !isSuppressionReason(recipient.reasonCode)) {
    refuse(CAMPAIGN_RECIPIENT_SUPPRESSED, 'the recipient is not SUPPRESSED with a closed reason');
  }
  const payload: CampaignRecipientSuppressedPayloadV1 = {
    campaign_recipient_id: recipient.id,
    campaign_id: run.campaignId,
    campaign_run_id: run.id,
    reason_code: recipient.reasonCode,
    suppressed_at: iso(recipient.stateChangedAt),
  };
  return envelope(
    actor,
    CAMPAIGN_RECIPIENT_SUPPRESSED,
    recipientAggregate(recipient),
    recipient.stateChangedAt,
    payload,
  );
}

/**
 * The send request (D-4): exactly the interface agreed with FIX-ENG-007 (I-1), from `sendRequestFor`
 * alone plus the instant of the move. Nothing else of the recipient row travels: no consent-read
 * instant, no reason, no state.
 */
export function sendRequestedEvent(
  actor: EventActor,
  recipient: CampaignRecipient,
  run: CampaignRun,
  campaign: Campaign,
): OutboxEventInput {
  if (recipient.state !== 'SEND_REQUESTED' || recipient.consentCheckedAt === null) {
    refuse(CAMPAIGN_SEND_REQUESTED, 'the recipient is not SEND_REQUESTED with its live read');
  }
  const request = sendRequestFor(recipient, run, campaign);
  const payload: CampaignSendRequestedPayloadV1 = {
    campaign_recipient_id: request.campaignRecipientId,
    campaign_id: request.campaignId,
    campaign_run_id: request.campaignRunId,
    recipient_user_id: request.recipientUserId,
    property_id: request.propertyId,
    campaign_type: request.campaignType,
    requested_at: iso(recipient.stateChangedAt),
  };
  return envelope(
    actor,
    CAMPAIGN_SEND_REQUESTED,
    recipientAggregate(recipient),
    recipient.stateChangedAt,
    payload,
  );
}

/** The event a record announces, from the facts given; `undefined` for a record with no event. */
export function eventOf(
  record: EventRecord,
  actor: EventActor,
  facts: EventFacts,
): OutboxEventInput | undefined {
  const key = `${record.aggregate}:${record.operation}`;
  const announced = EVENT_OF_RECORD[key];
  if (announced === undefined) {
    throw new TypeError(`the record ${key} has no entry in the event table (FIX-GROW-004 D-2)`);
  }
  if (announced === NO_EVENT) return undefined;
  if (announced === UNDECIDED_EVENT) {
    throw new TypeError(`the record ${key} announces an undecided event (OD-W9-10)`);
  }
  switch (announced) {
    case CAMPAIGN_CREATED.constant:
      return campaignCreatedEvent(actor, need(CAMPAIGN_CREATED, facts.campaign, 'campaign'));
    case CAMPAIGN_SCHEDULED.constant:
      return campaignScheduledEvent(
        actor,
        need(CAMPAIGN_SCHEDULED, facts.campaign, 'campaign'),
        need(CAMPAIGN_SCHEDULED, facts.run, 'run'),
        need(CAMPAIGN_SCHEDULED, facts.approvedAt, 'approval instant'),
      );
    case CAMPAIGN_RUN_STARTED.constant:
      return campaignRunStartedEvent(
        actor,
        need(CAMPAIGN_RUN_STARTED, facts.campaign, 'campaign'),
        need(CAMPAIGN_RUN_STARTED, facts.run, 'run'),
      );
    case CAMPAIGN_RUN_FAILED.constant:
      return campaignRunFailedEvent(
        actor,
        need(CAMPAIGN_RUN_FAILED, facts.campaign, 'campaign'),
        need(CAMPAIGN_RUN_FAILED, facts.run, 'run'),
        need(CAMPAIGN_RUN_FAILED, facts.failureCode, 'failure code'),
      );
    case CAMPAIGN_RECIPIENT_ELIGIBLE.constant:
      return recipientEligibleEvent(
        actor,
        need(CAMPAIGN_RECIPIENT_ELIGIBLE, facts.recipient, 'recipient'),
        need(CAMPAIGN_RECIPIENT_ELIGIBLE, facts.run, 'run'),
      );
    case CAMPAIGN_RECIPIENT_SUPPRESSED.constant:
      return recipientSuppressedEvent(
        actor,
        need(CAMPAIGN_RECIPIENT_SUPPRESSED, facts.recipient, 'recipient'),
        need(CAMPAIGN_RECIPIENT_SUPPRESSED, facts.run, 'run'),
      );
    case CAMPAIGN_SEND_REQUESTED.constant:
      return sendRequestedEvent(
        actor,
        need(CAMPAIGN_SEND_REQUESTED, facts.recipient, 'recipient'),
        need(CAMPAIGN_SEND_REQUESTED, facts.run, 'run'),
        need(CAMPAIGN_SEND_REQUESTED, facts.campaign, 'campaign'),
      );
    default:
      throw new TypeError(`${key}: no builder for ${announced}`);
  }
}

/**
 * Appends the event a record announces in the caller's transaction (D-2). Never catches: a refused
 * or failing append rolls the state change back (AC-1 atomicity).
 */
export async function publishRecord(
  outbox: Outbox,
  tx: Transaction,
  record: EventRecord,
  actor: EventActor,
  facts: EventFacts,
): Promise<void> {
  const event = eventOf(record, actor, facts);
  if (event !== undefined) await outbox.append(tx, event);
}
