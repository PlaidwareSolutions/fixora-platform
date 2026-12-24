import { AppError } from '@fixora/platform-errors';

import type {
  Campaign,
  CampaignRecipient,
  CampaignRun,
  NewAttribution,
} from '../aggregates/model.js';
import { GROWTH_CAMPAIGN_VERSION_IMMUTABLE } from '../errors/growth-errors.js';
import {
  GROWTH_APPROVER_IS_DRAFTER,
  GROWTH_CAMPAIGN_TYPE_UNDECIDED,
  GROWTH_CAPACITY_CAMPAIGN_NOT_PERMITTED,
  GROWTH_DELIVERY_NOT_OWNED,
  GROWTH_SEGMENT_ATTRIBUTE_GATED,
  GROWTH_SEGMENT_ATTRIBUTE_NOT_ALLOWED,
} from '../errors/growth-rule-errors.js';
import { assertThat, isCode, isDate, isRecord, isUuid } from '../value-objects/checks.js';
import {
  CAMPAIGN_TYPES,
  type CampaignType,
  TRIGGER_TYPES,
  isGatedSegmentAttribute,
  isSegmentAttribute,
} from '../value-objects/vocabulary.js';
import { assertCampaign, assertRecipient, assertRun, precondition } from './common.js';

/**
 * The invariants of Growth specification section 6 and the founder-decided refusals as pure rules
 * the application layer calls (FIX-GROW-003 plan section 4, decisions D-4 and D-10 to D-12). No
 * clock, no database, no environment. Invariant 2 and 3 are the classifiers of
 * `recipient-facts.ts`; this file holds 1, 4, 5 and 6, the campaign type (OD-W9-04), the segment
 * allowlist and its counsel gate (OD-W9-07, OD-W9-22) and the second person (OD-W9-06).
 */

// OD-W9-04 (i): the seasonal maintenance reminder only -----------------------------------------

/** `GROWTH_CAMPAIGN_TYPE_UNDECIDED` for any type but the one founder round 27 decided. */
export function assertCampaignTypeDecided(campaignType: unknown): void {
  if (!(CAMPAIGN_TYPES as readonly unknown[]).includes(campaignType)) {
    throw new AppError(GROWTH_CAMPAIGN_TYPE_UNDECIDED);
  }
}

// invariant 6 (outline A-9; FD-12 open): capacity-driven campaigns -----------------------------

/**
 * The demand source of a capacity-driven campaign: the specification's `CapacityDemandScan` job
 * (section 16). Named here only so the rule can refuse it.
 */
export const CAPACITY_DEMAND_SOURCE = 'CAPACITY_DEMAND_SCAN';

/**
 * Invariant 6: "Capacity-driven campaigns must respect market/service eligibility and economics
 * rules". The economics rules (FD-12) are undecided, so the input is absent and a capacity-driven
 * campaign is refused (`ECONOMICS_RULES_UNDECIDED`). With rules named it is still not a decided
 * campaign type (OD-W9-04 (i)); the requirement that brings capacity campaigns replaces this rule.
 * A staff-scheduled source passes; any other source is an undecided type.
 */
export function assertDemandSourcePermitted(source: unknown, economicsRules?: unknown): void {
  if (source === CAPACITY_DEMAND_SOURCE) {
    if (economicsRules === undefined || economicsRules === null) {
      throw new AppError(GROWTH_CAPACITY_CAMPAIGN_NOT_PERMITTED, {
        details: { reason: 'ECONOMICS_RULES_UNDECIDED' },
      });
    }
    throw new AppError(GROWTH_CAMPAIGN_TYPE_UNDECIDED);
  }
  if (!(TRIGGER_TYPES as readonly unknown[]).includes(source)) {
    throw new AppError(GROWTH_CAMPAIGN_TYPE_UNDECIDED);
  }
}

// OD-W9-07 and OD-W9-22: the closed allowlist and its counsel gate ------------------------------

export function assertSegmentAttributePermitted(attribute: unknown): void {
  if (!isSegmentAttribute(attribute)) throw new AppError(GROWTH_SEGMENT_ATTRIBUTE_NOT_ALLOWED);
  if (isGatedSegmentAttribute(attribute)) {
    throw new AppError(GROWTH_SEGMENT_ATTRIBUTE_GATED, {
      details: { reason: 'AWAITING_COUNSEL' },
    });
  }
}

// OD-W9-06: a second person approves each campaign send -----------------------------------------

export interface CampaignApproval {
  /** The campaign version the approver approves; the run must run this version. */
  readonly campaignVersionId: string;
  /** Every staff member who wrote the version: its creation, audience, trigger or rules. */
  readonly draftedByUserIds: readonly string[];
  readonly approvedByUserId: string;
}

/**
 * Founder round 27 (question 7): a staff member other than the drafter approves each campaign send;
 * the stricter reading holds in every environment (register OD-W9-06), so unlike ADR-0010 PE-19
 * there is no development exception. Whoever wrote any part of the version may not approve it.
 */
export function assertSecondPersonApproval(approval: CampaignApproval, operation: string): void {
  assertThat(isRecord(approval), operation, 'approval', 'an approval');
  assertThat(
    isUuid(approval.campaignVersionId),
    operation,
    'approval.campaignVersionId',
    'a lowercase uuid',
  );
  assertThat(
    Array.isArray(approval.draftedByUserIds) &&
      approval.draftedByUserIds.length > 0 &&
      approval.draftedByUserIds.every(isUuid),
    operation,
    'approval.draftedByUserIds',
    'a non-empty list of lowercase uuids',
  );
  assertThat(
    isUuid(approval.approvedByUserId),
    operation,
    'approval.approvedByUserId',
    'a lowercase uuid',
  );
  if (approval.draftedByUserIds.includes(approval.approvedByUserId)) {
    throw new AppError(GROWTH_APPROVER_IS_DRAFTER);
  }
}

// invariant 4: a version is immutable once a run starts ------------------------------------------

/**
 * Before any change to a campaign version (its audience, trigger or rules): refused with
 * `GROWTH_CAMPAIGN_VERSION_IMMUTABLE` when any run of the campaign names it. The same line as the
 * schema's `*_run_started` guards (FIX-GROW-001 D-6): a run names its version from its creation, so
 * the version is frozen from then on, which is at least "once a run starts".
 */
export function assertVersionMutable(
  campaignVersionId: string,
  runs: readonly CampaignRun[],
): void {
  const operation = 'assertVersionMutable';
  assertThat(isUuid(campaignVersionId), operation, 'campaignVersionId', 'a lowercase uuid');
  assertThat(Array.isArray(runs), operation, 'runs', "the campaign's runs");
  for (const run of runs) {
    assertRun(run, operation);
    if (run.campaignVersionId === campaignVersionId) {
      throw new AppError(GROWTH_CAMPAIGN_VERSION_IMMUTABLE);
    }
  }
}

// invariant 1: Growth decides who, why and when; Engagement decides how --------------------------

/**
 * What Growth hands Engagement for one send (FIX-GROW-004 publishes it as `CAMPAIGN_SEND_REQUESTED`):
 * references to Growth's own records and the person, and the campaign type (the WHY), never a
 * channel, an address, a template, content or a time of delivery. Engagement picks its own template
 * from the campaign type (FIX-GROW-004 D-4, the interface agreed with FIX-ENG-007 on 2026-12-01).
 */
export interface GrowthSendRequest {
  readonly campaignId: string;
  readonly campaignRunId: string;
  readonly campaignRecipientId: string;
  readonly recipientUserId: string;
  readonly propertyId: string | null;
  readonly campaignType: CampaignType;
}

export function sendRequestFor(
  recipient: CampaignRecipient,
  run: CampaignRun,
  campaign: Campaign,
): GrowthSendRequest {
  const operation = 'sendRequestFor';
  assertRecipient(recipient, operation);
  assertRun(run, operation);
  assertCampaign(campaign, operation);
  assertThat(recipient.campaignRunId === run.id, operation, 'run', "the recipient's own run");
  assertThat(run.campaignId === campaign.id, operation, 'campaign', "the run's own campaign");
  assertCampaignTypeDecided(campaign.campaignType);
  const request = Object.freeze({
    campaignId: run.campaignId,
    campaignRunId: run.id,
    campaignRecipientId: recipient.id,
    recipientUserId: recipient.recipientUserId,
    propertyId: recipient.propertyId,
    campaignType: campaign.campaignType,
  });
  assertNoDeliveryDetail(request);
  return request;
}

/** A key naming how a message is delivered or what it says: Engagement's, never Growth's. */
const DELIVERY_KEY =
  /(channel|address|email|phone|sms|push|contact|template|content|body|subject|message|locale|quiet|deliver)/i;

/** The key paths of `value` that name a delivery detail (nested, cycle-safe). */
export function deliveryDetailFindings(value: unknown): string[] {
  const findings: string[] = [];
  const seen = new WeakSet<object>();
  const visit = (node: unknown, path: string): void => {
    if (typeof node !== 'object' || node === null || seen.has(node)) return;
    seen.add(node);
    for (const [key, child] of Object.entries(node)) {
      const at = path === '' ? key : `${path}.${key}`;
      if (DELIVERY_KEY.test(key)) findings.push(at);
      visit(child, at);
    }
  };
  visit(value, '');
  return findings;
}

/** `GROWTH_DELIVERY_NOT_OWNED` naming the first offending key path (never its value). */
export function assertNoDeliveryDetail(value: unknown): void {
  const [first] = deliveryDetailFindings(value);
  if (first !== undefined) {
    throw new AppError(GROWTH_DELIVERY_NOT_OWNED, { details: { field: first } });
  }
}

// invariant 5: attribution is derived and never mutates transactional truth ----------------------

/** A canonical event another domain published, observed by reference (FIX-GROW-004 consumes it). */
export interface ObservedEvent {
  readonly eventId: string;
  readonly eventType: string;
  readonly occurredAt: Date;
}

/** The recipient states a person was sent to (an attribution fact names a sent recipient). */
const SENT_STATES: readonly string[] = Object.freeze(['SENT', 'CONVERTED']);

/**
 * Invariant 5 (OD-W9-10 A: facts only): the one write attribution makes is a new Growth
 * attribution fact naming the observed event by reference. The observed event is read, never
 * changed (it is not even copied by reference), and nothing of another domain is written or named
 * beyond the event's id and type.
 */
export function attributionFact(
  recipient: CampaignRecipient,
  observed: ObservedEvent,
): Omit<NewAttribution, 'id'> {
  const operation = 'attributionFact';
  assertRecipient(recipient, operation);
  assertThat(isRecord(observed), operation, 'observed', 'an observed event');
  assertThat(isUuid(observed.eventId), operation, 'observed.eventId', 'a lowercase uuid');
  assertThat(isCode(observed.eventType), operation, 'observed.eventType', 'an upper-case code');
  assertThat(isDate(observed.occurredAt), operation, 'observed.occurredAt', 'a valid Date');
  if (!SENT_STATES.includes(recipient.state)) throw precondition('NOT_SENT');
  return Object.freeze({
    campaignRecipientId: recipient.id,
    sourceEventId: observed.eventId,
    sourceEventType: observed.eventType,
    occurredAt: new Date(observed.occurredAt.getTime()),
  });
}

/**
 * OD-W9-10 A (FIX-VS-011 plan F-4): the fact of an event that happened AFTER the reminder was
 * recorded as sent, or `undefined` when it did not. There is no upper limit, because the decision
 * names no window, and no claim: the recipient does not move.
 */
export function factAfterReminder(
  recipient: CampaignRecipient,
  observed: ObservedEvent,
): Omit<NewAttribution, 'id'> | undefined {
  const fact = attributionFact(recipient, observed);
  return fact.occurredAt.getTime() > recipient.stateChangedAt.getTime() ? fact : undefined;
}
