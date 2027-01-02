import type {
  Appointment,
  Assignment,
  AvailabilityWindowRecord,
  JobOffer,
  ServiceRequest,
} from './model.js';
import type {
  AppointmentState,
  AssignmentEndReason,
  JobOfferState,
  ServiceRequestState,
} from '../value-objects/vocabulary.js';
import type { VisitAction } from '../state-machines/visit-allowance.js';

/**
 * The DTOs of `contracts/public.ts` (FIX-FUL-001; specification section 8: purpose-built, never
 * persistence entities). Area-level only: no requester, no property or diagnostic-case id but in the
 * household's own request read (`HomeownerServiceRequestDto`), no technician position and no ETA (OD-W4-05, OD-W4-06, OD-W4-09 fail closed), and nothing that
 * names a price (OD-W4-08).
 */

export interface ServiceRequestDto {
  readonly id: string;
  readonly state: ServiceRequestState;
  readonly state_changed_at: string;
  readonly trade_code: string;
  readonly postal_code: string | null;
  readonly version: number;
}

export interface JobOfferDto {
  readonly id: string;
  readonly match_candidate_id: string;
  readonly service_request_id: string;
  readonly state: JobOfferState;
  readonly offered_at: string | null;
  readonly expires_at: string | null;
  readonly version: number;
}

export interface AssignmentDto {
  readonly id: string;
  readonly match_candidate_id: string;
  readonly service_request_id: string;
  readonly assigned_at: string;
  readonly ended_at: string | null;
  /** FIX-FUL-008: why it ended (a closed code); null while live. Staff answers only. */
  readonly end_reason: AssignmentEndReason | null;
  readonly version: number;
}

export interface AppointmentDto {
  readonly id: string;
  readonly service_request_id: string;
  readonly state: AppointmentState;
  readonly window_starts_at: string | null;
  readonly window_ends_at: string | null;
  readonly version: number;
}

const iso = (value: Date | null): string | null => value?.toISOString() ?? null;

export const toServiceRequestDto = (value: ServiceRequest): ServiceRequestDto =>
  Object.freeze({
    id: value.id,
    state: value.state,
    state_changed_at: value.stateChangedAt.toISOString(),
    trade_code: value.tradeCode,
    postal_code: value.postalCode,
    version: value.version,
  });

export const toJobOfferDto = (value: JobOffer): JobOfferDto =>
  Object.freeze({
    id: value.id,
    match_candidate_id: value.matchCandidateId,
    service_request_id: value.serviceRequestId,
    state: value.state,
    offered_at: iso(value.offeredAt),
    expires_at: iso(value.expiresAt),
    version: value.version,
  });

export const toAssignmentDto = (value: Assignment): AssignmentDto =>
  Object.freeze({
    id: value.id,
    match_candidate_id: value.matchCandidateId,
    service_request_id: value.serviceRequestId,
    assigned_at: value.assignedAt.toISOString(),
    ended_at: iso(value.endedAt),
    end_reason: value.endReason,
    version: value.version,
  });

export const toAppointmentDto = (value: Appointment): AppointmentDto =>
  Object.freeze({
    id: value.id,
    service_request_id: value.serviceRequestId,
    state: value.state,
    window_starts_at: iso(value.windowStartsAt),
    window_ends_at: iso(value.windowEndsAt),
    version: value.version,
  });

// FIX-FUL-007: the visit read model, one shape per audience (plan section 4). The two allowance
// shapes share a field name on the wire but never a type or a schema.

/**
 * The homeowner's request read: the request, its CURRENT appointment id (D-6) and, for a viewer, the
 * reasons a cancellation of the whole request may give now (G-FUL-002-1 step 1b). An empty list means
 * that cancelling is not offered.
 *
 * It names the home and the diagnostic case it was made for, so that the page can say what was reported
 * and for which home. The route authorised the reader on that very home; the ids open nothing by
 * themselves: the home and the case are read under their own permission.
 */
export interface HomeownerServiceRequestDto extends ServiceRequestDto {
  readonly property_id: string;
  readonly diagnostic_case_id: string;
  readonly current_appointment_id: string | null;
  readonly allowed_actions?: { readonly cancel: { readonly reason_codes: readonly string[] } };
  /** Fixora closed the request, and which of the two reasons a homeowner is told (Q7a); absent otherwise. */
  readonly closed_by_staff?: { readonly reason_code: string | null };
  /** G-ID-009-4: staff ask if Fixora should go on looking. Only for who may answer, only while open. */
  readonly question?: { readonly question_id: string; readonly asked_at: string };
  /** A technician has the job, no visit is booked and every time the homeowner gave is over; else absent. */
  readonly times_passed?: true;
}

export const toHomeownerServiceRequestDto = (
  value: ServiceRequest,
  currentAppointmentId: string | null,
  cancelReasonCodes?: readonly string[],
  closedByStaff?: { readonly reasonCode: string | null },
  question?: { readonly id: string; readonly askedAt: Date },
  timesPassed = false,
): HomeownerServiceRequestDto =>
  Object.freeze({
    ...toServiceRequestDto(value),
    property_id: value.propertyId,
    diagnostic_case_id: value.diagnosticCaseId,
    current_appointment_id: currentAppointmentId,
    ...(cancelReasonCodes === undefined
      ? {}
      : {
          allowed_actions: Object.freeze({
            cancel: Object.freeze({ reason_codes: Object.freeze([...cancelReasonCodes]) }),
          }),
        }),
    ...(closedByStaff === undefined
      ? {}
      : { closed_by_staff: Object.freeze({ reason_code: closedByStaff.reasonCode }) }),
    ...(question === undefined
      ? {}
      : {
          question: Object.freeze({
            question_id: question.id,
            asked_at: question.askedAt.toISOString(),
          }),
        }),
    ...(timesPassed ? { times_passed: true as const } : {}),
  });

/**
 * What the homeowner may do now (FIX-HO-009 H-3): the replacement windows the server offers and the
 * cancellation reasons it accepts. An empty list means that action is not offered.
 */
export interface HomeownerAppointmentAllowanceDto {
  readonly reschedule: { readonly windows: readonly AvailabilityWindowDto[] };
  readonly cancel: { readonly reason_codes: readonly string[] };
}

export interface HomeownerAppointmentDto extends AppointmentDto {
  readonly allowed_actions: HomeownerAppointmentAllowanceDto;
  /**
   * FIX-FUL-006 review m7: the IANA zone of the request's service region (the zone its blocks were
   * booked in), through the same `RegionTimeZonePort`; `null` when unknown. Display only here.
   */
  readonly time_zone?: string | null;
}

export const toHomeownerAppointmentDto = (
  value: Appointment,
  allowance: HomeownerAppointmentAllowanceDto,
  timeZone?: string | null,
): HomeownerAppointmentDto =>
  Object.freeze({
    ...toAppointmentDto(value),
    allowed_actions: allowance,
    ...(timeZone === undefined ? {} : { time_zone: timeZone }),
  });

/** What the assigned technician may do now (FIX-TECH-004 D3, FIX-TECH-005 D2): the server's words. */
export interface TechnicianAppointmentDto extends AppointmentDto {
  readonly allowed_actions: readonly VisitAction[];
  /** FIX-TECH-020: on the technician's single read only; display only. */
  readonly time_zone?: string | null;
}

/**
 * FIX-TECH-020 (lead ruling; gaps G-TECH-020-1 and 2): what a technician needs to place an arrival
 * window, read after the transaction (`technician-schedule-facts.ts`).
 */
export interface TechnicianScheduleFactsDto {
  /** The decided arrival length of the version that applies to the request; null when none is readable. */
  readonly arrival_window_minutes: number | null;
  /** The IANA zone of the request's service region; null when unknown. Display only. */
  readonly time_zone: string | null;
}

export const toTechnicianAppointmentDto = (
  value: Appointment,
  allowed: readonly VisitAction[],
): TechnicianAppointmentDto =>
  Object.freeze({ ...toAppointmentDto(value), allowed_actions: Object.freeze([...allowed]) });

/** A window of the homeowner's availability, in which the technician picks the arrival window (OD-W4-04 A). */
export interface AvailabilityWindowDto {
  readonly starts_at: string;
  readonly ends_at: string;
}

/**
 * What a technician sees of an offer, before and after accepting it: area level only (OD-W4-09
 * fails closed), never the property, the case, the requester, an address or a name. Guard G-7 holds
 * the key list: adding a field fails the allowlist test.
 */
export interface TechnicianOfferDto {
  readonly id: string;
  readonly service_request_id: string;
  readonly state: JobOffer['state'];
  readonly offered_at: string | null;
  readonly expires_at: string | null;
  readonly trade_code: string;
  readonly postal_code: string | null;
  readonly service_region_id: string | null;
  readonly availability_windows: readonly AvailabilityWindowDto[];
  readonly version: number;
}

/** What the assigned technician sees of their assignment: ids, times, area and the windows to schedule in. */
export interface TechnicianAssignmentDto {
  readonly id: string;
  readonly service_request_id: string;
  readonly assigned_at: string;
  readonly ended_at: string | null;
  readonly trade_code: string;
  readonly postal_code: string | null;
  readonly service_region_id: string | null;
  readonly availability_windows: readonly AvailabilityWindowDto[];
  readonly version: number;
}

const windowsOf = (
  windows: readonly AvailabilityWindowRecord[],
): readonly AvailabilityWindowDto[] =>
  Object.freeze(
    windows.map((w) =>
      Object.freeze({ starts_at: w.startsAt.toISOString(), ends_at: w.endsAt.toISOString() }),
    ),
  );

export const toTechnicianOfferDto = (
  offer: JobOffer,
  request: ServiceRequest,
  windows: readonly AvailabilityWindowRecord[],
): TechnicianOfferDto =>
  Object.freeze({
    id: offer.id,
    service_request_id: offer.serviceRequestId,
    state: offer.state,
    offered_at: iso(offer.offeredAt),
    expires_at: iso(offer.expiresAt),
    trade_code: request.tradeCode,
    postal_code: request.postalCode,
    service_region_id: request.serviceRegionId,
    availability_windows: windowsOf(windows),
    version: offer.version,
  });

/**
 * One job of the technician's list (FIX-FUL-007 D-7, review m3): the assignment as `GetAssignment`
 * shows it, its current appointment and whether a visit time may be set. Area level only.
 */
export interface TechnicianAssignmentListItemDto
  extends TechnicianAssignmentDto, TechnicianScheduleFactsDto {
  /** The latest appointment of THIS assignment that is not in a terminal state; null when none. */
  readonly current_appointment_id: string | null;
  /**
   * The scheduling command's state rule accepts (request ASSIGNED or SCHEDULED, assignment live, no
   * live appointment); eligibility, freshness, policy and the window stay the command's to judge.
   */
  readonly can_schedule: boolean;
}

export const toTechnicianAssignmentDto = (
  assignment: Assignment,
  request: ServiceRequest,
  windows: readonly AvailabilityWindowRecord[],
): TechnicianAssignmentDto =>
  Object.freeze({
    id: assignment.id,
    service_request_id: assignment.serviceRequestId,
    assigned_at: assignment.assignedAt.toISOString(),
    ended_at: iso(assignment.endedAt),
    trade_code: request.tradeCode,
    postal_code: request.postalCode,
    service_region_id: request.serviceRegionId,
    availability_windows: windowsOf(windows),
    version: assignment.version,
  });
