import type { ApiFailure } from '@fixora/api-client';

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
  | 'recent_sign_in';

export type CredentialRefusalEffect = 'keep' | 'refetch' | 'second_factor' | 'step_up' | 'retry';

export interface CredentialRefusal {
  readonly id: CredentialRefusalId | RefusalId;
  readonly effect: CredentialRefusalEffect;
  /** The support reference: the correlation identifier of the call. */
  readonly reference: string;
  /** Closed reason codes the server named (`details.reason_codes`), shown as they are. */
  readonly reasonCodes?: readonly string[];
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
    title: 'Someone independent of this company must decide this',
    body: 'The server refused because you belong to the technician’s company or are the technician. Ask a staff member independent of the company. Nothing was changed.',
  },
  decider_unknown: {
    title: 'Your independence from this company could not be confirmed',
    body: 'The server could not read your memberships, so it refused. Try again later or ask another staff member. Nothing was changed.',
  },
  step_gate_not_met: {
    title: 'The requirements of this step are not met',
    body: 'The server’s check of this step answered no. The reasons it named are listed below. Nothing was changed.',
  },
  step_gate_undetermined: {
    title: 'This step could not be decided',
    body: 'The server could not decide this step (for example no step policy is active), so it refused and routes it to a person. Nothing was changed.',
  },
  not_eligible: {
    title: 'The technician is not eligible',
    body: 'The server’s eligibility check refused. The reasons it named are listed below. The record was read again.',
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
    body: 'Check the identifier. The record was read again.',
  },
  credential_not_found: {
    title: 'That credential was not found',
    body: 'The record was read again.',
  },
  contractor_not_found: {
    title: 'The technician’s company was not found',
    body: 'The record was read again.',
  },
  write_rejected: {
    title: 'The server did not accept what was sent',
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
    title: 'That clear reason does not fit this block',
    body: 'The server refused the clear reason for this kind of block. Choose another. What you typed is kept. Nothing was changed.',
  },
  override_company_person: {
    title: 'Someone independent of this company must clear this block',
    body: 'The server refused because you belong to the company concerned or are the technician. Ask a staff member independent of the company. Nothing was changed.',
  },
  override_scope_unknown: {
    title: 'Your independence from this company could not be confirmed',
    body: 'The server could not show that you are independent of the company, so it refused. Nothing was changed.',
  },
  reason_required: {
    title: 'A reason is required',
    body: 'Write why you are clearing the block, without control characters. What you typed is kept.',
  },
  recent_sign_in: {
    title: 'Sign in again to confirm it is you',
    body: 'Clearing a block needs a sign-in from the last 15 minutes. Sign in again, then confirm once more. What you typed is kept and nothing was sent twice.',
  },
});

export function credentialCopy(id: CredentialRefusal['id']): RefusalCopy {
  return (
    (CREDENTIAL_COPY as Readonly<Record<string, RefusalCopy>>)[id] ?? REFUSAL_COPY[id as RefusalId]
  );
}
