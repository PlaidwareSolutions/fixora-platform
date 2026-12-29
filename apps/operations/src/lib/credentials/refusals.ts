import type { ApiFailure } from '@fixora/api-client';
import type { EarlierUnknown } from '@fixora/staff-shell';

import { RECENT_SIGN_IN_CODE } from '../access';
import { REFUSAL_COPY, type RefusalCopy, type RefusalId, refusalOf } from '../review/refusals';

/**
 * What the server's refusal of a credential review call means on screen (FIX-OPSW-007 D-8). The
 * stable `code` is read, never the `message`. Supply and Trust & Risk codes the routes answer have
 * their own closed id and text; everything else (the staff rules, the client states, the generic
 * codes) is the review screens' mapping, which denies by default (`refused`, with the reference).
 *
 * Effects: `keep` (stay, the text is kept), `refetch` (the record is not as shown: read again),
 * `second_factor` (the gate's own screen), `step_up` (a power action needs a sign-in from the last
 * 15 minutes, D-10) or `retry`.
 */

export type CredentialRefusalId =
  | 'self_approval'
  | 'decider_unknown'
  | 'step_gate_not_met'
  | 'step_gate_undetermined'
  | 'not_eligible'
  | 'profile_not_approved'
  | 'evidence_missing'
  | 'expiry_invalid'
  | 'credential_not_under_review'
  | 'transition_invalid'
  | 'background_check_unavailable'
  | 'supply_storage_unavailable'
  | 'technician_not_found'
  | 'credential_not_found'
  | 'contractor_not_found'
  | 'write_rejected'
  | 'block_not_found'
  | 'block_changed'
  | 'clear_reason_mismatch'
  | 'override_company_person'
  | 'override_scope_unknown'
  | 'reason_required'
  | 'recent_sign_in'
  | 'block_already_active'
  | 'block_subject_unknown'
  | 'risk_source_unavailable'
  | 'skill_unknown'
  | 'skill_retired'
  | 'invitations_unavailable'
  | 'invitation_closed'
  | 'case_not_opened';

export type CredentialRefusalEffect = 'keep' | 'refetch' | 'second_factor' | 'step_up' | 'retry';

export interface CredentialRefusal {
  readonly id: CredentialRefusalId | RefusalId;
  readonly effect: CredentialRefusalEffect;
  /** The support reference: the correlation identifier of the call. */
  readonly reference: string;
  /** Closed reason codes the server named (`details.reason_codes`), shown as they are. */
  readonly reasonCodes?: readonly string[];
  /** The account lacks exactly the route's permission (see the review screens' `Refusal`). */
  readonly permissionMissing?: true;
  /** An earlier press had no clear answer: "nothing was changed" is not said alone (`withEarlier`). */
  readonly earlierUnknown?: EarlierUnknown;
}

interface Mapped {
  readonly id: CredentialRefusal['id'];
  readonly effect: CredentialRefusalEffect;
}

const BY_CODE: Readonly<Record<string, Mapped>> = Object.freeze({
  [RECENT_SIGN_IN_CODE]: { id: 'recent_sign_in', effect: 'step_up' },
  SUPPLY_SELF_APPROVAL_REFUSED: { id: 'self_approval', effect: 'keep' },
  SUPPLY_DECIDER_SCOPE_UNKNOWN: { id: 'decider_unknown', effect: 'keep' },
  SUPPLY_STEP_GATE_NOT_SATISFIED: { id: 'step_gate_not_met', effect: 'keep' },
  SUPPLY_STEP_GATE_UNDETERMINED: { id: 'step_gate_undetermined', effect: 'keep' },
  SUPPLY_NOT_ELIGIBLE: { id: 'not_eligible', effect: 'refetch' },
  SUPPLY_SERVICE_PROFILE_NOT_APPROVED: { id: 'profile_not_approved', effect: 'refetch' },
  SUPPLY_CREDENTIAL_EVIDENCE_MISSING: { id: 'evidence_missing', effect: 'refetch' },
  SUPPLY_CREDENTIAL_EXPIRY_INVALID: { id: 'expiry_invalid', effect: 'refetch' },
  SUPPLY_CREDENTIAL_NOT_UNDER_REVIEW: { id: 'credential_not_under_review', effect: 'refetch' },
  SUPPLY_INVALID_STATE_TRANSITION: { id: 'transition_invalid', effect: 'refetch' },
  SUPPLY_IDEMPOTENCY_MISMATCH: { id: 'transition_invalid', effect: 'refetch' },
  SUPPLY_BACKGROUND_CHECK_UNAVAILABLE: { id: 'background_check_unavailable', effect: 'keep' },
  SUPPLY_STORAGE_UNAVAILABLE: { id: 'supply_storage_unavailable', effect: 'retry' },
  SUPPLY_TECHNICIAN_NOT_FOUND: { id: 'technician_not_found', effect: 'refetch' },
  SUPPLY_CREDENTIAL_NOT_FOUND: { id: 'credential_not_found', effect: 'refetch' },
  SUPPLY_CONTRACTOR_NOT_FOUND: { id: 'contractor_not_found', effect: 'refetch' },
  SUPPLY_WRITE_CONFLICT: { id: 'transition_invalid', effect: 'refetch' },
  SUPPLY_WRITE_REJECTED: { id: 'write_rejected', effect: 'keep' },
  SUPPLY_REQUEST_INVALID: { id: 'write_rejected', effect: 'keep' },
  ELIGIBILITY_BLOCK_NOT_FOUND: { id: 'block_not_found', effect: 'refetch' },
  ELIGIBILITY_BLOCK_TRANSITION_INVALID: { id: 'block_changed', effect: 'refetch' },
  ELIGIBILITY_BLOCK_CLEAR_REASON_MISMATCH: { id: 'clear_reason_mismatch', effect: 'keep' },
  OVERRIDE_CONTRACTOR_PERSON_REFUSED: { id: 'override_company_person', effect: 'keep' },
  OVERRIDE_SCOPE_UNKNOWN: { id: 'override_scope_unknown', effect: 'keep' },
  RISK_TRANSITION_REASON_REQUIRED: { id: 'reason_required', effect: 'keep' },
  RISK_REQUEST_INVALID: { id: 'write_rejected', effect: 'keep' },
  RISK_WRITE_REJECTED: { id: 'write_rejected', effect: 'keep' },
  // Part 2: the staff block, the skills, the invitation and the case
  ELIGIBILITY_BLOCK_ALREADY_ACTIVE: { id: 'block_already_active', effect: 'refetch' },
  ELIGIBILITY_BLOCK_SUBJECT_UNKNOWN: { id: 'block_subject_unknown', effect: 'refetch' },
  RISK_INPUT_SOURCE_UNAVAILABLE: { id: 'risk_source_unavailable', effect: 'retry' },
  SUPPLY_REFERENCE_UNKNOWN: { id: 'skill_unknown', effect: 'refetch' },
  SUPPLY_REFERENCE_RETIRED: { id: 'skill_retired', effect: 'refetch' },
  IDENTITY_ORGANIZATION_INVITATIONS_UNAVAILABLE: { id: 'invitations_unavailable', effect: 'keep' },
  IDENTITY_ORGANIZATION_INVITATION_NOT_FOUND: { id: 'invitation_closed', effect: 'keep' },
  IDENTITY_TRANSITION_NOT_ALLOWED: { id: 'invitation_closed', effect: 'keep' },
  IDENTITY_REQUEST_INVALID: { id: 'write_rejected', effect: 'keep' },
  IDENTITY_WRITE_REJECTED: { id: 'write_rejected', effect: 'keep' },
  OPERATIONS_CASE_DUPLICATE: { id: 'case_not_opened', effect: 'keep' },
  OPERATIONS_CASE_KIND_UNKNOWN: { id: 'case_not_opened', effect: 'keep' },
  OPERATIONS_SUBJECT_TYPE_NOT_ALLOWED: { id: 'case_not_opened', effect: 'keep' },
  OPERATIONS_REQUEST_INVALID: { id: 'case_not_opened', effect: 'keep' },
  OPERATIONS_WRITE_REJECTED: { id: 'case_not_opened', effect: 'keep' },
  OPERATIONS_WRITE_CONFLICT: { id: 'case_not_opened', effect: 'keep' },
  RISK_ACTOR_NOT_PERMITTED: { id: 'forbidden', effect: 'keep' },
});

const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** The closed reason codes of a policy refusal; anything that is not a code is dropped. */
function reasonCodesOf(details: Readonly<Record<string, unknown>>): readonly string[] | undefined {
  const codes = details.reason_codes;
  if (!Array.isArray(codes)) return undefined;
  const kept = codes.filter((code): code is string => typeof code === 'string' && CODE.test(code));
  return kept.length === 0 ? undefined : kept;
}

export function credentialRefusalOf(failure: ApiFailure): CredentialRefusal {
  const reference = failure.correlationId;
  if (failure.kind === 'api') {
    const mapped = BY_CODE[failure.code];
    if (mapped !== undefined) {
      const reasonCodes =
        mapped.id === 'step_gate_not_met' || mapped.id === 'not_eligible'
          ? reasonCodesOf(failure.details)
          : undefined;
      return { ...mapped, reference, ...(reasonCodes === undefined ? {} : { reasonCodes }) };
    }
  }
  return refusalOf(failure);
}

/** Plain functional text. No legal, licensing or reason wording is written here. */
const CREDENTIAL_COPY: Readonly<Record<CredentialRefusalId, RefusalCopy>> = Object.freeze({
  self_approval: {
    title: 'Someone independent of this company must do this',
    body: 'Fixora refused because you belong to the technician’s company or are the technician. Ask a staff member independent of the company. Nothing was changed.',
  },
  decider_unknown: {
    title: 'Your independence from this company could not be confirmed',
    body: 'Fixora could not read your memberships, so it refused. Try again later or ask another staff member. Nothing was changed.',
  },
  step_gate_not_met: {
    title: 'The requirements of this step are not met',
    body: 'Fixora’s check of this step answered no. The reasons it named are listed below. Nothing was changed.',
  },
  step_gate_undetermined: {
    title: 'This step could not be decided',
    body: 'Fixora could not decide this step (for example no step policy is active), so it refused and routes it to a person. Nothing was changed.',
  },
  not_eligible: {
    title: 'The technician is not eligible',
    body: 'Fixora’s eligibility check refused. The reasons it named are listed below. The record was read again.',
  },
  profile_not_approved: {
    title: 'The service profile is not approved',
    body: 'The technician cannot be activated until the service profile is approved. The record was read again.',
  },
  evidence_missing: {
    title: 'This credential has no confirmed document',
    body: 'A credential is verified only with a confirmed upload. The record was read again.',
  },
  expiry_invalid: {
    title: 'This credential has no valid expiry date',
    body: 'A verified credential needs an expiry date in the future. The record was read again.',
  },
  credential_not_under_review: {
    title: 'This credential is no longer under review',
    body: 'Its documents can be read only while it is submitted or being verified. The record was read again.',
  },
  transition_invalid: {
    title: 'The record is no longer in the state this action needs',
    body: 'The record was read again. Check what you see before you act.',
  },
  background_check_unavailable: {
    title: 'The background check could not be read',
    body: 'No background-check provider is available, so no outcome can be recorded. Nothing was written.',
  },
  supply_storage_unavailable: {
    title: 'Documents cannot be read right now',
    body: 'The storage is not available. Try again in a moment.',
  },
  technician_not_found: {
    title: 'That technician was not found',
    body: 'Check the technician reference. The record was read again.',
  },
  credential_not_found: {
    title: 'That credential was not found',
    body: 'The record was read again.',
  },
  contractor_not_found: {
    title: 'That company was not found',
    body: 'The record was read again.',
  },
  write_rejected: {
    title: 'Fixora did not accept what was sent',
    body: 'Check the fields. What you typed is kept. Nothing was changed.',
  },
  block_not_found: {
    title: 'That block was not found',
    body: 'The blocks were read again.',
  },
  block_changed: {
    title: 'This block is no longer active',
    body: 'It was cleared or expired. The blocks were read again.',
  },
  clear_reason_mismatch: {
    title: 'That reason for clearing does not fit this block',
    body: 'Fixora refused the reason for clearing for this kind of block. Choose another. What you typed is kept. Nothing was changed.',
  },
  override_company_person: {
    title: 'Someone independent of this company must clear this block',
    body: 'Fixora refused because you belong to the company concerned or are the technician. Ask a staff member independent of the company. Nothing was changed.',
  },
  override_scope_unknown: {
    title: 'Your independence from this company could not be confirmed',
    body: 'Fixora could not show that you are independent of the company, so it refused. Nothing was changed.',
  },
  reason_required: {
    title: 'A reason is required',
    body: 'Write your reason on one line, without control characters. What you typed is kept.',
  },
  recent_sign_in: {
    title: 'Sign in again to confirm it is you',
    body: 'This action needs a sign-in from the last 15 minutes. Sign in again, then confirm once more. What you typed is kept and nothing was sent twice.',
  },
  block_already_active: {
    title: 'A staff block is already active',
    body: 'Only one staff block can be active at a time, so none was added. The blocks were read again.',
  },
  block_subject_unknown: {
    title: 'Fixora does not know who this block is for',
    body: 'No block was placed. The record was read again.',
  },
  risk_source_unavailable: {
    title: 'Fixora could not check who this block is for',
    body: 'Confirm again: the same request is sent, so a block is placed once. What you typed is kept.',
  },
  skill_unknown: {
    title: 'A skill you chose does not exist',
    body: 'Nothing was changed. The skills were read again.',
  },
  skill_retired: {
    title: 'A skill you chose is retired',
    body: 'A retired skill cannot be given to a technician. Nothing was changed. The skills were read again.',
  },
  invitations_unavailable: {
    title: 'Invitations are not available here',
    body: 'This environment does not issue invitations yet. Nothing was created. Give your lead the reference.',
  },
  invitation_closed: {
    title: 'That invitation can no longer be cancelled',
    body: 'It was already accepted, cancelled or it expired. If someone you did not expect accepted it, tell your lead now.',
  },
  case_not_opened: {
    title: 'Fixora did not open a case',
    body: 'No case was opened and nothing changed on the record. Try once more; if it is refused again, give your lead the reference.',
  },
});

export function credentialCopy(id: CredentialRefusal['id']): RefusalCopy {
  return (
    (CREDENTIAL_COPY as Readonly<Record<string, RefusalCopy>>)[id] ?? REFUSAL_COPY[id as RefusalId]
  );
}
