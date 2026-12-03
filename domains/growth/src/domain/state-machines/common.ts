import { AppError } from '@fixora/platform-errors';

import type { Campaign, CampaignRecipient, CampaignRun } from '../aggregates/model.js';
import {
  GROWTH_INVALID_STATE_TRANSITION,
  GROWTH_PRECONDITION_NOT_MET,
} from '../errors/growth-rule-errors.js';
import { assertThat, isDate, isRecord, isUuid, isVersionNumber } from '../value-objects/checks.js';
import { isCampaignState, isRecipientState } from '../value-objects/vocabulary.js';
import { type MachineDefinition, targetOf } from './transitions.js';

/**
 * Helpers shared by the operations (FIX-GROW-003 plan section 4). Pure: no clock, no database, no
 * environment.
 */

/** Why a campaign was paused (decision D-6; OD-W9-24 A: "a campaign run that fails stops"). */
export const PAUSE_CAUSES = Object.freeze(['STAFF', 'RUN_FAILED'] as const);
export type PauseCause = (typeof PAUSE_CAUSES)[number];

/** FIX-GROW-004 D-10: why a job paused a run (OD-W9-24 A); closed codes, never free text. */
export const RUN_FAILURE_CODES = Object.freeze([
  'AUDIENCE_SOURCE_UNAVAILABLE',
  'AUDIENCE_SOURCE_REFUSED',
  'AUDIENCE_UNREADABLE',
  'STEP_CONTRACT_FAULT',
] as const);
export type RunFailureCode = (typeof RUN_FAILURE_CODES)[number];

/**
 * What an operation did, for FIX-GROW-002's audit and FIX-GROW-004's events: closed values and ids
 * of Growth records only, never a user id other than the approver's, a property id, a segment value
 * or a contact detail.
 */
export interface TransitionRecord {
  readonly aggregate: string;
  readonly operation: string;
  readonly aggregateId: string;
  /** Campaign moves: the version the operation read (the compare-and-set of the save). */
  readonly versionRead?: number;
  readonly from: string;
  readonly to: string;
  /** `validateCampaign`, `approveCampaign`: the campaign version validated or approved. */
  readonly campaignVersionId?: string;
  /** `approveCampaign`: the second person (OD-W9-06; decision D-4). */
  readonly approvedByUserId?: string;
  /** `startCampaignRun`, `completeCampaign`: the run the campaign state carries. */
  readonly campaignRunId?: string;
  /** `pauseCampaign`: why (OD-W9-24 A). */
  readonly pauseCause?: PauseCause;
  /** Every recipient move into `SUPPRESSED`, `INELIGIBLE` or `FAILED`: the evidence, as a code. */
  readonly reasonCode?: string;
  /** `requestSend`: the instant consent, preference and suppression were read (invariant 2). */
  readonly consentCheckedAt?: Date;
  /** `recordConversion`: the attribution policy the decision used (OD-W9-10). */
  readonly attributionPolicy?: { readonly policyName: string; readonly policyVersion: number };
}

/** The first check of every operation: a pair the table does not hold is refused, nothing is written. */
export function moveTarget<State extends string, Operation extends string>(
  machine: MachineDefinition<State, Operation>,
  from: State,
  operation: Operation,
): State {
  const to = targetOf(machine, from, operation);
  if (to === undefined) {
    throw new AppError(GROWTH_INVALID_STATE_TRANSITION, {
      details: { aggregate: machine.aggregate, from, operation },
    });
  }
  return to;
}

export const PRECONDITIONS = Object.freeze([
  'AUDIENCE_MISSING',
  'TRIGGER_MISSING',
  'SEGMENTS_MISSING',
  'VERSION_NOT_OF_CAMPAIGN',
  'VERSION_NOT_VALIDATED',
  'RUN_NOT_OF_CAMPAIGN',
  'RUN_VERSION_NOT_APPROVED',
  'RUN_ALREADY_STARTED',
  'RUN_NOT_OPEN',
  'NOT_ELIGIBLE',
  'NOT_INELIGIBLE',
  'NOT_SUPPRESSED',
  'CONSENT_READ_STALE',
  'OUTCOME_NOT_ACCEPTED',
  'OUTCOME_NOT_FAILED',
  'OUTSIDE_ATTRIBUTION_WINDOW',
  'NOT_SENT',
] as const);
export type Precondition = (typeof PRECONDITIONS)[number];

export function precondition(name: Precondition): AppError {
  return new AppError(GROWTH_PRECONDITION_NOT_MET, { details: { precondition: name } });
}

/** Callers pass loaded aggregates; anything else is a programming error (the `TypeError` pattern). */
export function assertCampaign(value: unknown, operation: string): asserts value is Campaign {
  assertThat(isRecord(value), operation, 'campaign', 'a loaded campaign');
  const c = value as Record<string, unknown>;
  assertThat(isUuid(c.id), operation, 'campaign.id', 'a lowercase uuid');
  assertThat(isVersionNumber(c.version), operation, 'campaign.version', 'a version');
  assertThat(isCampaignState(c.state), operation, 'campaign.state', 'a known state');
  // the type is checked by the rule that needs it (OD-W9-04), not here: a stored type is a string
  assertThat(typeof c.campaignType === 'string', operation, 'campaign.campaignType', 'a string');
}

export function assertRecipient(
  value: unknown,
  operation: string,
): asserts value is CampaignRecipient {
  assertThat(isRecord(value), operation, 'recipient', 'a loaded campaign recipient');
  const r = value as Record<string, unknown>;
  assertThat(isUuid(r.id), operation, 'recipient.id', 'a lowercase uuid');
  assertThat(isUuid(r.campaignRunId), operation, 'recipient.campaignRunId', 'a lowercase uuid');
  assertThat(isUuid(r.recipientUserId), operation, 'recipient.recipientUserId', 'a lowercase uuid');
  assertThat(isRecipientState(r.state), operation, 'recipient.state', 'a known state');
  assertThat(isDate(r.stateChangedAt), operation, 'recipient.stateChangedAt', 'a valid Date');
}

export function assertRun(value: unknown, operation: string): asserts value is CampaignRun {
  assertThat(isRecord(value), operation, 'run', 'a loaded campaign run');
  const u = value as Record<string, unknown>;
  assertThat(isUuid(u.id), operation, 'run.id', 'a lowercase uuid');
  assertThat(isUuid(u.campaignId), operation, 'run.campaignId', 'a lowercase uuid');
  assertThat(isUuid(u.campaignVersionId), operation, 'run.campaignVersionId', 'a lowercase uuid');
  assertThat(
    u.startedAt === null || isDate(u.startedAt),
    operation,
    'run.startedAt',
    'a Date or null',
  );
  assertThat(u.endedAt === null || isDate(u.endedAt), operation, 'run.endedAt', 'a Date or null');
}

/** The run of this campaign; a run of another campaign is the caller's error. */
export function assertRunOf(campaign: Campaign, run: unknown, operation: string): CampaignRun {
  assertRun(run, operation);
  assertThat(run.campaignId === campaign.id, operation, 'run', "the campaign's own run");
  return run;
}

/** A run that started and has not ended: the one the campaign's `RUNNING` or `PAUSED` carries. */
export const isOpenRun = (run: CampaignRun): boolean =>
  run.startedAt !== null && run.endedAt === null;

/** What a move adds to its record beyond the aggregate, the operation and the two states. */
export type TransitionEvidence = Partial<
  Pick<
    TransitionRecord,
    | 'campaignVersionId'
    | 'approvedByUserId'
    | 'campaignRunId'
    | 'pauseCause'
    | 'reasonCode'
    | 'consentCheckedAt'
    | 'attributionPolicy'
  >
>;

export function record(
  machine: MachineDefinition<string, string>,
  operation: string,
  subject: { readonly id: string; readonly version?: number },
  from: string,
  to: string,
  extra: TransitionEvidence = {},
): TransitionRecord {
  return Object.freeze({
    aggregate: machine.aggregate,
    operation,
    aggregateId: subject.id,
    ...(subject.version === undefined ? {} : { versionRead: subject.version }),
    from,
    to,
    ...extra,
  });
}
