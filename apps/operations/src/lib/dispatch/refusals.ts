import type { ApiFailure } from '@fixora/api-client';
import type { EarlierUnknown } from '@fixora/staff-shell';

import { RECENT_SIGN_IN_CODE } from '../access';
import { type RefusalCopy, type RefusalId, recordCopy, refusalOf } from '../review/refusals';

/**
 * What the server's refusal of a dispatch call means on screen (FIX-OPSW-006 D-7). The stable `code`
 * is read, never the `message`. The Fulfillment codes the nine routes answer have their own closed id
 * and text; everything else (the staff rules, the client states, the generic codes such as
 * `VERSION_CONFLICT`) is the review screens' mapping, which denies by default (`refused`, with the
 * reference).
 *
 * Effects: `keep` (stay, the text is kept), `refetch` (the request is not as shown: read again; never
 * resend), `second_factor` (the gate's own screen), `step_up` (the takeover needs a sign-in from the
 * last 15 minutes, D-8) or `retry`.
 */

export type DispatchRefusalId =
  | 'recent_sign_in'
  | 'state_changed'
  | 'visit_under_way'
  | 'precondition_not_met'
  | 'customer_did_not_ask'
  | 'question_open'
  | 'question_not_approved'
  | 'work_started'
  | 'work_completed'
  | 'open_offer'
  | 'not_eligible'
  | 'eligibility_stale'
  | 'eligibility_undetermined'
  | 'actor_not_permitted'
  | 'request_not_found'
  | 'write_rejected'
  | 'policy_unavailable'
  | 'port_unavailable'
  | 'schedule_refused'
  // the case link (Part 2, P2-4)
  | 'case_not_opened';

export type DispatchRefusalEffect = 'keep' | 'refetch' | 'second_factor' | 'step_up' | 'retry';

export interface DispatchRefusal {
  readonly id: DispatchRefusalId | RefusalId;
  readonly effect: DispatchRefusalEffect;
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
  readonly id: DispatchRefusal['id'];
  readonly effect: DispatchRefusalEffect;
}

const BY_CODE: Readonly<Record<string, Mapped>> = Object.freeze({
  [RECENT_SIGN_IN_CODE]: { id: 'recent_sign_in', effect: 'step_up' },
  FULFILLMENT_INVALID_STATE_TRANSITION: { id: 'state_changed', effect: 'refetch' },
  FULFILLMENT_PRECONDITION_NOT_MET: { id: 'precondition_not_met', effect: 'refetch' },
  FULFILLMENT_OPEN_OFFER_EXISTS: { id: 'open_offer', effect: 'refetch' },
  FULFILLMENT_OFFER_ALREADY_ACCEPTED: { id: 'state_changed', effect: 'refetch' },
  FULFILLMENT_OFFER_EXPIRED: { id: 'state_changed', effect: 'refetch' },
  FULFILLMENT_IDEMPOTENCY_MISMATCH: { id: 'state_changed', effect: 'refetch' },
  FULFILLMENT_WRITE_CONFLICT: { id: 'state_changed', effect: 'refetch' },
  FULFILLMENT_NOT_ELIGIBLE: { id: 'not_eligible', effect: 'keep' },
  FULFILLMENT_ELIGIBILITY_STALE: { id: 'eligibility_stale', effect: 'keep' },
  FULFILLMENT_ELIGIBILITY_UNDETERMINED: { id: 'eligibility_undetermined', effect: 'keep' },
  FULFILLMENT_ACTOR_NOT_PERMITTED: { id: 'actor_not_permitted', effect: 'keep' },
  FULFILLMENT_SERVICE_REQUEST_NOT_FOUND: { id: 'request_not_found', effect: 'refetch' },
  FULFILLMENT_REQUEST_INVALID: { id: 'write_rejected', effect: 'keep' },
  FULFILLMENT_WRITE_REJECTED: { id: 'write_rejected', effect: 'keep' },
  FULFILLMENT_POLICY_UNAVAILABLE: { id: 'policy_unavailable', effect: 'retry' },
  FULFILLMENT_BOOKING_POLICY_UNAVAILABLE: { id: 'policy_unavailable', effect: 'keep' },
  FULFILLMENT_PORT_UNAVAILABLE: { id: 'port_unavailable', effect: 'retry' },
  FULFILLMENT_APPOINTMENT_OVERLAP: { id: 'schedule_refused', effect: 'keep' },
  FULFILLMENT_APPOINTMENT_WINDOW_INVALID: { id: 'schedule_refused', effect: 'keep' },
  FULFILLMENT_RESCHEDULE_LIMIT: { id: 'schedule_refused', effect: 'keep' },
  // `createOpsCase` (Part 2, P2-4). A duplicate that names its case is an answer, not a refusal
  // (`case-link.ts`); one that names none is refused here, as every other Operations code is
  OPERATIONS_CASE_DUPLICATE: { id: 'case_not_opened', effect: 'keep' },
  OPERATIONS_CASE_KIND_UNKNOWN: { id: 'case_not_opened', effect: 'keep' },
  OPERATIONS_SUBJECT_TYPE_NOT_ALLOWED: { id: 'case_not_opened', effect: 'keep' },
  OPERATIONS_REQUEST_INVALID: { id: 'case_not_opened', effect: 'keep' },
  OPERATIONS_WRITE_REJECTED: { id: 'case_not_opened', effect: 'keep' },
  OPERATIONS_WRITE_CONFLICT: { id: 'case_not_opened', effect: 'keep' },
});

/** The refused preconditions with words of their own; every other one is `precondition_not_met`. */
const BY_PRECONDITION: Readonly<Record<string, Mapped>> = Object.freeze({
  // the takeover's refusal while a visit is under way changes nothing: say so, do not re-read
  VISIT_UNDER_WAY: { id: 'visit_under_way', effect: 'keep' },
  // the close because the customer asked (G-FUL-002-1, Q7a)
  HOMEOWNER_DID_NOT_ASK: { id: 'customer_did_not_ask', effect: 'refetch' },
  // the question in the app (G-ID-009-4)
  QUESTION_OPEN: { id: 'question_open', effect: 'refetch' },
  QUESTION_WORDING_NOT_SET: { id: 'question_not_approved', effect: 'keep' },
  WORK_STARTED: { id: 'work_started', effect: 'refetch' },
  WORK_COMPLETED: { id: 'work_completed', effect: 'refetch' },
});

const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** The closed reason codes of an eligibility refusal; anything that is not a code is dropped. */
function reasonCodesOf(details: Readonly<Record<string, unknown>>): readonly string[] | undefined {
  const codes = details.reason_codes;
  if (!Array.isArray(codes)) return undefined;
  const kept = codes.filter((code): code is string => typeof code === 'string' && CODE.test(code));
  return kept.length === 0 ? undefined : kept;
}

export function dispatchRefusalOf(failure: ApiFailure): DispatchRefusal {
  const reference = failure.correlationId;
  if (failure.kind === 'api') {
    const mapped = BY_CODE[failure.code];
    if (mapped !== undefined) {
      const { precondition } = failure.details;
      if (
        mapped.id === 'precondition_not_met' &&
        typeof precondition === 'string' &&
        Object.hasOwn(BY_PRECONDITION, precondition)
      ) {
        return { ...(BY_PRECONDITION[precondition] ?? mapped), reference };
      }
      const reasonCodes = mapped.id === 'not_eligible' ? reasonCodesOf(failure.details) : undefined;
      return { ...mapped, reference, ...(reasonCodes === undefined ? {} : { reasonCodes }) };
    }
  }
  return refusalOf(failure);
}

/** Plain functional text. No legal or reason wording is written here. */
const DISPATCH_COPY: Readonly<Record<DispatchRefusalId, RefusalCopy>> = Object.freeze({
  recent_sign_in: {
    title: 'Sign in again to confirm it is you',
    body: 'This step needs a sign-in from the last 15 minutes. Sign in again, then confirm once more. What you typed is kept and nothing was sent twice.',
  },
  state_changed: {
    title: 'The request is no longer in the state this action needs',
    body: 'The request was read again. Check what you see before you act. Nothing was sent again.',
  },
  visit_under_way: {
    title: 'A visit is already under way',
    body: 'The technician is already on the way or has arrived, so Fixora refused the takeover and nothing changed. Another staff step ends such a visit. No screen offers it yet: ask your lead to run it from the staff runbook.',
  },
  precondition_not_met: {
    title: 'The request is not ready for this action',
    body: 'Fixora refused because the request is not in the state this action needs. The request was read again.',
  },
  customer_did_not_ask: {
    title: 'No wish to close is on record',
    body: 'The last thing the customer said was not that they want to close, so nothing was closed. The request was read again. Look at what they said last. If they did ask, record that first, then close.',
  },
  question_open: {
    title: 'A question is waiting for their answer',
    body: 'The customer was asked in the app and has not answered yet. No second question was sent, and nothing was closed. The request was read again. If they tell you to close it, record that first, then close.',
  },
  question_not_approved: {
    title: 'This question cannot be used yet',
    body: 'The owner has not approved its words, so the customer was not asked. Try to reach them another way, and record that try.',
  },
  work_started: {
    title: 'The work has already started',
    body: 'A job whose work has started cannot be closed here, and nothing was closed. The request was read again. Look at its work orders and tell your lead: another technician may have to finish the job.',
  },
  work_completed: {
    title: 'The work is already finished',
    body: 'A finished job cannot be closed here, and nothing was closed. The request was read again. Assign nobody, and tell your lead that the work is done.',
  },
  open_offer: {
    title: 'An offer is still open',
    body: 'The technician’s answer or the offer’s expiry comes first. The request was read again.',
  },
  not_eligible: {
    title: 'That technician is not eligible',
    body: 'Fixora checked eligibility again and refused. The reasons it named are listed below. Nothing was changed.',
  },
  eligibility_stale: {
    title: 'Eligibility could not be confirmed as current',
    body: 'Fixora’s eligibility facts were too old to assign on. Nothing was changed; try again later or choose another technician.',
  },
  eligibility_undetermined: {
    title: 'Eligibility could not be decided',
    body: 'Fixora could not decide whether the technician is eligible for this request, so it refused. Nothing was changed.',
  },
  actor_not_permitted: {
    title: 'You cannot take this action on this request',
    body: 'Fixora refused you for this request, for example because it is about your own home, because you cannot assign yourself or somebody of your own company, or because you have a tie to the job. Ask another staff member. Nothing was changed.',
  },
  request_not_found: {
    title: 'That request was not found',
    body: 'Check the request reference. The list was read again.',
  },
  write_rejected: {
    title: 'Fixora did not accept what was sent',
    body: 'Check the fields. What you typed is kept. Nothing was changed.',
  },
  policy_unavailable: {
    title: 'The rules for this request could not be read',
    body: 'Fixora could not read the policy it needs, so it refused. Try again later. Nothing was changed.',
  },
  port_unavailable: {
    title: 'A fact this action needs could not be read',
    body: 'Fixora could not read something it needs right now. Try again in a moment. Nothing was changed.',
  },
  schedule_refused: {
    title: 'Fixora refused the schedule this would create',
    body: 'The assignment would conflict with the technician’s schedule rules. Nothing was changed; choose another technician or ask your lead.',
  },
  case_not_opened: {
    title: 'Fixora did not open a case',
    body: 'No case was opened and nothing changed on the request. Try once more; if it is refused again, give your lead the reference.',
  },
});

export function dispatchCopy(id: DispatchRefusal['id']): RefusalCopy {
  return (
    (DISPATCH_COPY as Readonly<Record<string, RefusalCopy>>)[id] ?? recordCopy(id as RefusalId)
  );
}
