import { AppError } from '@fixora/platform-errors';

import type { Campaign, CampaignRecipient, RecipientStateChange } from '../aggregates/model.js';
import {
  GROWTH_ATTRIBUTION_RULE_UNDECIDED,
  GROWTH_SEND_NOT_PERMITTED,
} from '../errors/growth-rule-errors.js';
import { assertThat, isDate, isRecord } from '../value-objects/checks.js';
import { mintChange } from './changes.js';
import {
  type TransitionRecord,
  assertCampaign,
  assertRecipient,
  assertRunOf,
  isOpenRun,
  moveTarget,
  precondition,
  record,
} from './common.js';
import { type ObservedEvent, attributionFact } from './invariant-rules.js';
import {
  type EvaluationFacts,
  type FailureReason,
  type IneligibilityReason,
  type SendFacts,
  type SuppressionReason,
  classifySendOutcome,
  evaluationStep,
  readAttributionPolicy,
  sendStep,
} from './recipient-facts.js';
import {
  RECIPIENT_MACHINE,
  type RecipientOperation,
  SENDING_CAMPAIGN_STATE,
} from './transitions.js';

/**
 * The `CampaignRecipient` operations (FIX-GROW-003 plan section 3, decisions D-5, D-7 to D-10).
 * Pure functions of the loaded recipient and explicit facts, each returning the minted change to
 * save under the state it read (the FIX-GROW-001 compare-and-set) and one transition record, or
 * throwing having written nothing. The table is checked first.
 *
 * "If consent/eligibility is uncertain, suppress" (specification section 17): `markEligible` and
 * `requestSend` move only when the decision of `recipient-facts.ts` says so; an unknown, failed or
 * non-authoritative read can only ever be `SUPPRESSED`.
 */

export interface RecipientMove {
  readonly change: RecipientStateChange;
  readonly transition: TransitionRecord;
}

function move(
  recipient: CampaignRecipient,
  operation: RecipientOperation,
  evidence: {
    readonly reasonCode?: SuppressionReason | IneligibilityReason | FailureReason;
    readonly consentCheckedAt?: Date;
    readonly attributionPolicy?: NonNullable<TransitionRecord['attributionPolicy']>;
  } = {},
): RecipientMove {
  const to = moveTarget(RECIPIENT_MACHINE, recipient.state, operation);
  return Object.freeze({
    change: mintChange({
      id: recipient.id,
      expectedState: recipient.state,
      state: to,
      reasonCode: evidence.reasonCode ?? null,
      consentCheckedAt: evidence.consentCheckedAt ?? null,
    }),
    transition: record(RECIPIENT_MACHINE, operation, recipient, recipient.state, to, evidence),
  });
}

/** `CANDIDATE -> ELIGIBLE`: only when every fact is known, authoritative and permits. */
export function markEligible(recipient: CampaignRecipient, facts: EvaluationFacts): RecipientMove {
  assertRecipient(recipient, 'markEligible');
  moveTarget(RECIPIENT_MACHINE, recipient.state, 'markEligible');
  if (evaluationStep(facts).operation !== 'markEligible') throw precondition('NOT_ELIGIBLE');
  return move(recipient, 'markEligible');
}

/** `CANDIDATE -> INELIGIBLE`: a definite, authoritative non-match of the audience. */
export function markIneligible(
  recipient: CampaignRecipient,
  facts: EvaluationFacts,
): RecipientMove {
  assertRecipient(recipient, 'markIneligible');
  moveTarget(RECIPIENT_MACHINE, recipient.state, 'markIneligible');
  const step = evaluationStep(facts);
  if (step.operation !== 'markIneligible') throw precondition('NOT_INELIGIBLE');
  return move(recipient, 'markIneligible', { reasonCode: step.reason });
}

/**
 * `CANDIDATE -> SUPPRESSED` (the evaluation's facts) or `ELIGIBLE -> SUPPRESSED` (the recheck before
 * a send, invariant 2). The reason is the decision's, never the caller's.
 */
export function suppressRecipient(
  recipient: CampaignRecipient,
  facts: EvaluationFacts | SendFacts,
  at: Date,
): RecipientMove {
  assertRecipient(recipient, 'suppressRecipient');
  moveTarget(RECIPIENT_MACHINE, recipient.state, 'suppressRecipient');
  const step =
    recipient.state === 'CANDIDATE'
      ? evaluationStep(facts as EvaluationFacts)
      : sendStep(facts as SendFacts, at);
  if (step.operation !== 'suppressRecipient') throw precondition('NOT_SUPPRESSED');
  return move(recipient, 'suppressRecipient', { reasonCode: step.reason });
}

/**
 * What a person's own event says (FIX-GROW-004 D-5; outline amendment A-2), and the reason it fixes.
 * Published by Customer & Identity, the owner of consent and preference (FD-14 statement 1): a
 * withdrawn marketing consent, the marketing topic switched off, the account's erasure due.
 */
export const CONTACT_EVENT_REASONS = Object.freeze({
  MARKETING_CONSENT_WITHDRAWN: 'CONSENT_NOT_GRANTED',
  MARKETING_PREFERENCE_DISABLED: 'PREFERENCE_OPTED_OUT',
  ACCOUNT_ERASURE_DUE: 'ERASURE_REQUESTED',
} as const satisfies Readonly<Record<string, SuppressionReason>>);
export type ContactEventCause = keyof typeof CONTACT_EVENT_REASONS;

/** The pending states a person's event suppresses: the machine's sources of `suppressRecipient`. */
export const PENDING_RECIPIENT_STATES: readonly CampaignRecipient['state'][] = Object.freeze(
  RECIPIENT_MACHINE.transitions
    .filter((t) => t.operation === 'suppressRecipient')
    .map((t) => t.from),
);

/**
 * `CANDIDATE -> SUPPRESSED` or `ELIGIBLE -> SUPPRESSED` on a person's own event (FIX-GROW-004 D-5):
 * the existing arrow, no new one. The reason is the cause's (a closed map), never the caller's. A
 * recipient past `ELIGIBLE` is refused by the table: a send request already made is Engagement's to
 * recheck at delivery (invariant 2).
 */
export function suppressOnContactEvent(
  recipient: CampaignRecipient,
  cause: ContactEventCause,
): RecipientMove {
  assertRecipient(recipient, 'suppressOnContactEvent');
  assertThat(
    Object.hasOwn(CONTACT_EVENT_REASONS, cause),
    'suppressOnContactEvent',
    'cause',
    'a contact event cause',
  );
  moveTarget(RECIPIENT_MACHINE, recipient.state, 'suppressRecipient');
  return move(recipient, 'suppressRecipient', { reasonCode: CONTACT_EVENT_REASONS[cause] });
}

/** `EvaluateRecipient`: the one move the facts call for (`ELIGIBLE`, `INELIGIBLE` or `SUPPRESSED`). */
export function evaluateRecipient(
  recipient: CampaignRecipient,
  facts: EvaluationFacts,
): RecipientMove {
  assertRecipient(recipient, 'evaluateRecipient');
  moveTarget(RECIPIENT_MACHINE, recipient.state, 'markEligible');
  const step = evaluationStep(facts);
  if (step.operation === 'markEligible') return move(recipient, 'markEligible');
  return move(recipient, step.operation, { reasonCode: step.reason });
}

export interface SendContext {
  readonly campaign: Campaign;
  readonly run: unknown;
}

function assertSendPermitted(
  recipient: CampaignRecipient,
  context: SendContext,
  operation: string,
) {
  assertThat(isRecord(context), operation, 'context', 'a send context');
  assertCampaign(context.campaign, operation);
  const run = assertRunOf(context.campaign, context.run, operation);
  assertThat(recipient.campaignRunId === run.id, operation, 'run', "the recipient's own run");
  // decision D-7: a PAUSED (or any other non-running) campaign requests nothing more
  if (context.campaign.state !== SENDING_CAMPAIGN_STATE) {
    throw new AppError(GROWTH_SEND_NOT_PERMITTED, { details: { reason: 'CAMPAIGN_NOT_RUNNING' } });
  }
  if (!isOpenRun(run)) {
    throw new AppError(GROWTH_SEND_NOT_PERMITTED, { details: { reason: 'RUN_NOT_OPEN' } });
  }
}

/**
 * `RequestCampaignSend`: `ELIGIBLE -> SEND_REQUESTED` (invariant 2). The campaign is `RUNNING` and
 * its run open; the contact read is authoritative, permits, and is no older than the freshness
 * bound the caller passes (no bound: refused, the recipient stays ELIGIBLE, review m-4); the frequency decision
 * permits. The change carries the instant of the read (`consent_checked_at`).
 */
export function requestSend(
  recipient: CampaignRecipient,
  context: SendContext,
  facts: SendFacts,
  at: Date,
): RecipientMove {
  const operation = 'requestSend';
  assertRecipient(recipient, operation);
  moveTarget(RECIPIENT_MACHINE, recipient.state, operation);
  assertThat(isDate(at), operation, 'at', 'a valid Date');
  assertSendPermitted(recipient, context, operation);
  const step = sendStep(facts, at);
  if (step.operation === 'holdSend') {
    throw new AppError(GROWTH_SEND_NOT_PERMITTED, { details: { reason: step.reason } });
  }
  if (step.operation === 'rereadContact') throw precondition('CONSENT_READ_STALE');
  if (step.operation !== 'requestSend') throw precondition('NOT_ELIGIBLE');
  return move(recipient, operation, { consentCheckedAt: step.consentCheckedAt });
}

/** The one move the recheck calls for: the send request, or `SUPPRESSED`. A stale read moves nothing. */
export function sendDecision(
  recipient: CampaignRecipient,
  context: SendContext,
  facts: SendFacts,
  at: Date,
): RecipientMove {
  assertRecipient(recipient, 'sendDecision');
  const step = sendStep(facts, at);
  if (step.operation === 'suppressRecipient') return suppressRecipient(recipient, facts, at);
  return requestSend(recipient, context, facts, at);
}

/** `SEND_REQUESTED -> SENT`: only on Engagement's exact acceptance; ambiguity moves nothing. */
export function recordSent(recipient: CampaignRecipient, outcome: unknown): RecipientMove {
  assertRecipient(recipient, 'recordSent');
  moveTarget(RECIPIENT_MACHINE, recipient.state, 'recordSent');
  if (classifySendOutcome(outcome) !== 'ACCEPTED') throw precondition('OUTCOME_NOT_ACCEPTED');
  return move(recipient, 'recordSent');
}

/** `SEND_REQUESTED -> FAILED` (amendment): only on Engagement's definite refusal or failure. */
export function recordSendFailure(recipient: CampaignRecipient, outcome: unknown): RecipientMove {
  assertRecipient(recipient, 'recordSendFailure');
  moveTarget(RECIPIENT_MACHINE, recipient.state, 'recordSendFailure');
  const outcomeClass = classifySendOutcome(outcome);
  if (outcomeClass === 'REFUSED') {
    return move(recipient, 'recordSendFailure', { reasonCode: 'ENGAGEMENT_REFUSED' });
  }
  if (outcomeClass === 'FAILED') {
    return move(recipient, 'recordSendFailure', { reasonCode: 'ENGAGEMENT_FAILED' });
  }
  throw precondition('OUTCOME_NOT_FAILED');
}

/**
 * `RecordCampaignConversion`: `SENT -> CONVERTED`. OD-W9-10 A decided facts only, so no attribution
 * policy exists and the move is refused (`GROWTH_ATTRIBUTION_RULE_UNDECIDED`): what followed a
 * reminder is kept as a fact (`factAfterReminder`). With a policy, the event must fall in its window after the
 * send. The observed event is never changed (invariant 5).
 */
export function recordConversion(
  recipient: CampaignRecipient,
  observed: ObservedEvent,
  attributionPolicy: unknown,
): RecipientMove {
  const operation = 'recordConversion';
  assertRecipient(recipient, operation);
  moveTarget(RECIPIENT_MACHINE, recipient.state, operation);
  const fact = attributionFact(recipient, observed);
  const policy = readAttributionPolicy(attributionPolicy);
  if (policy === undefined) throw new AppError(GROWTH_ATTRIBUTION_RULE_UNDECIDED);
  const after = fact.occurredAt.getTime() - recipient.stateChangedAt.getTime();
  if (after < 0 || after > policy.windowMs) throw precondition('OUTSIDE_ATTRIBUTION_WINDOW');
  return move(recipient, operation, {
    attributionPolicy: Object.freeze({
      policyName: policy.policyName,
      policyVersion: policy.policyVersion,
    }),
  });
}
