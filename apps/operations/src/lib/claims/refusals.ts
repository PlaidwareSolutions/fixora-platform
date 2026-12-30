import type { ApiFailure } from '@fixora/api-client';

import { RECENT_SIGN_IN_CODE } from '../access';
import { type RefusalCopy, type RefusalId, recordCopy, refusalOf } from '../review/refusals';

/**
 * What the server's refusal of a claim, complaint or incident call means on screen (FIX-OPSW-009 D-8;
 * Part 2 D-17). The stable `code` is read, never the `message`. Each Trust & Risk code the routes
 * answer has its own closed id and text; everything else (the staff rules, the client states, the generic codes) is the review
 * screens' mapping, which denies by default (`refused`, with the reference).
 *
 * Effects: `keep` (stay, what was typed is kept), `refetch` (the claim is not as shown: read again),
 * `second_factor` (the gate's own screen), `step_up` (a power action needs a sign-in from the last 15
 * minutes, D-9) or `retry`.
 */

export type ClaimRefusalId =
  | 'claim_not_found'
  | 'claim_changed'
  | 'evidence_already_recorded'
  | 'evidence_reference_unknown'
  | 'incident_unknown'
  | 'incident_mismatch'
  | 'work_order_unknown'
  | 'outcomes_not_approved'
  | 'outcome_not_listed'
  | 'decision_separation'
  | 'withdrawal_separation'
  | 'source_unavailable'
  | 'write_rejected'
  | 'recent_sign_in'
  // FIX-OPSW-009 Part 2: the complaint and incident codes
  | 'complaint_not_found'
  | 'complaint_changed'
  | 'categories_not_approved'
  | 'category_not_listed'
  | 'incident_not_found'
  | 'reasons_not_approved'
  | 'reason_not_listed'
  | 'occurred_at_invalid';

export type ClaimRefusalEffect = 'keep' | 'refetch' | 'second_factor' | 'step_up' | 'retry';

export interface ClaimRefusal {
  readonly id: ClaimRefusalId | RefusalId;
  readonly effect: ClaimRefusalEffect;
  /** The support reference: the correlation identifier of the call. */
  readonly reference: string;
}

interface Mapped {
  readonly id: ClaimRefusal['id'];
  readonly effect: ClaimRefusalEffect;
}

const BY_CODE: Readonly<Record<string, Mapped>> = Object.freeze({
  [RECENT_SIGN_IN_CODE]: { id: 'recent_sign_in', effect: 'step_up' },
  CLAIM_NOT_FOUND: { id: 'claim_not_found', effect: 'refetch' },
  CLAIM_TRANSITION_INVALID: { id: 'claim_changed', effect: 'refetch' },
  CLAIM_EVIDENCE_ALREADY_RECORDED: { id: 'evidence_already_recorded', effect: 'refetch' },
  CLAIM_EVIDENCE_REFERENCE_UNKNOWN: { id: 'evidence_reference_unknown', effect: 'keep' },
  CLAIM_INCIDENT_UNKNOWN: { id: 'incident_unknown', effect: 'keep' },
  CLAIM_INCIDENT_MISMATCH: { id: 'incident_mismatch', effect: 'keep' },
  CLAIM_WORK_ORDER_UNKNOWN: { id: 'work_order_unknown', effect: 'keep' },
  CLAIM_OUTCOMES_NOT_APPROVED: { id: 'outcomes_not_approved', effect: 'keep' },
  CLAIM_OUTCOME_NOT_LISTED: { id: 'outcome_not_listed', effect: 'keep' },
  CLAIM_DECISION_SEPARATION_REQUIRED: { id: 'decision_separation', effect: 'keep' },
  CLAIM_WITHDRAWAL_SEPARATION_REQUIRED: { id: 'withdrawal_separation', effect: 'keep' },
  COMPLAINT_NOT_FOUND: { id: 'complaint_not_found', effect: 'refetch' },
  COMPLAINT_TRANSITION_INVALID: { id: 'complaint_changed', effect: 'refetch' },
  COMPLAINT_WORK_ORDER_UNKNOWN: { id: 'work_order_unknown', effect: 'keep' },
  COMPLAINT_CATEGORIES_NOT_APPROVED: { id: 'categories_not_approved', effect: 'keep' },
  COMPLAINT_CATEGORY_NOT_LISTED: { id: 'category_not_listed', effect: 'keep' },
  INCIDENT_NOT_FOUND: { id: 'incident_not_found', effect: 'refetch' },
  INCIDENT_WORK_ORDER_UNKNOWN: { id: 'work_order_unknown', effect: 'keep' },
  INCIDENT_REASONS_NOT_APPROVED: { id: 'reasons_not_approved', effect: 'keep' },
  INCIDENT_REASON_NOT_LISTED: { id: 'reason_not_listed', effect: 'keep' },
  INCIDENT_OCCURRED_AT_INVALID: { id: 'occurred_at_invalid', effect: 'keep' },
  RISK_INPUT_SOURCE_UNAVAILABLE: { id: 'source_unavailable', effect: 'retry' },
  RISK_REQUEST_INVALID: { id: 'write_rejected', effect: 'keep' },
  RISK_WRITE_REJECTED: { id: 'write_rejected', effect: 'keep' },
  RISK_ACTOR_NOT_PERMITTED: { id: 'forbidden', effect: 'keep' },
});

export function claimRefusalOf(failure: ApiFailure): ClaimRefusal {
  if (failure.kind === 'api') {
    const mapped = BY_CODE[failure.code];
    if (mapped !== undefined) return { ...mapped, reference: failure.correlationId };
  }
  return refusalOf(failure);
}

/** Plain functional text. No claims-policy, legal or remediation wording is written here. */
const CLAIM_COPY: Readonly<Record<ClaimRefusalId, RefusalCopy>> = Object.freeze({
  claim_not_found: {
    title: 'That claim was not found',
    body: 'Check the claim reference. The claim was read again.',
  },
  claim_changed: {
    title: 'The claim is no longer in the step this action needs',
    body: 'Someone may have moved it. The claim was read again; check what you see before you act.',
  },
  evidence_already_recorded: {
    title: 'That reference is already recorded on this claim',
    body: 'The same reference is recorded once. The claim was read again.',
  },
  evidence_reference_unknown: {
    title: 'That reference was not found',
    body: 'Fixora found no record of that kind with that reference. Check the kind and the reference. What you typed is kept; nothing was recorded.',
  },
  incident_unknown: {
    title: 'That incident was not found',
    body: 'Check the incident reference. What you typed is kept; nothing was recorded.',
  },
  incident_mismatch: {
    title: 'That incident belongs to another work order',
    body: 'An incident can be named only on a claim of its own work order. What you typed is kept; nothing was recorded.',
  },
  work_order_unknown: {
    title: 'That work order was not found',
    body: 'Check the work order reference. What you typed is kept; nothing was opened.',
  },
  outcomes_not_approved: {
    title: 'No approved list of claim outcomes is in force',
    body: 'A claim can be decided only with an outcome from an approved list, and none is active yet. Nothing was changed.',
  },
  outcome_not_listed: {
    title: 'That outcome is not on the approved list',
    body: 'Fixora refused the outcome code. Check it. What you typed is kept; nothing was changed.',
  },
  decision_separation: {
    title: 'Someone other than the person who opened this claim must decide it',
    body: 'You opened this claim, so Fixora refused your decision. Ask another staff member. Nothing was changed.',
  },
  withdrawal_separation: {
    title: 'Someone other than the person who opened this claim must withdraw it',
    body: 'Fixora refused the withdrawal for the person who opened the claim. Ask another staff member. Nothing was changed.',
  },
  source_unavailable: {
    title: 'A record this needs could not be read',
    body: 'Fixora could not reach the record it checks (for example the work order). Try again in a moment. Nothing was changed.',
  },
  write_rejected: {
    title: 'Fixora did not accept what was sent',
    body: 'Check the fields. What you typed is kept. Nothing was changed.',
  },
  recent_sign_in: {
    title: 'Sign in again to confirm it is you',
    body: 'This step needs a sign-in from the last 15 minutes. Sign in again, then confirm once more. What you typed is kept and nothing was sent twice.',
  },
  complaint_not_found: {
    title: 'That complaint was not found',
    body: 'Check the complaint reference. Nothing was changed.',
  },
  complaint_changed: {
    title: 'The complaint is no longer in the step this action needs',
    body: 'Someone may have moved it. The complaint was read again; check what you see before you act.',
  },
  categories_not_approved: {
    title: 'No approved list of complaint categories is in force',
    body: 'A complaint can be opened only with a category from an approved list, and none is active yet. What you typed is kept; nothing was opened.',
  },
  category_not_listed: {
    title: 'That category is not on the approved list',
    body: 'Choose another. If every choice is refused, tell an engineer. What you typed is kept; nothing was opened.',
  },
  incident_not_found: {
    title: 'That incident was not found',
    body: 'Check the incident reference. Nothing was changed.',
  },
  reasons_not_approved: {
    title: 'No approved list of incident reasons is in force',
    body: 'An incident can be opened only with a reason from an approved list, and none is active yet. What you typed is kept; nothing was opened.',
  },
  reason_not_listed: {
    title: 'That reason is not on the approved list',
    body: 'Choose another. If every choice is refused, tell an engineer. What you typed is kept; nothing was opened.',
  },
  occurred_at_invalid: {
    title: 'That time cannot be used',
    body: 'The time it occurred must be a real date and time, and not in the future. What you typed is kept; nothing was opened.',
  },
});

export function claimCopy(id: ClaimRefusal['id']): RefusalCopy {
  return (CLAIM_COPY as Readonly<Record<string, RefusalCopy>>)[id] ?? recordCopy(id as RefusalId);
}
