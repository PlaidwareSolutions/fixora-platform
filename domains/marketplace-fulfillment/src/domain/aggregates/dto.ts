import type {
  Appointment,
  Assignment,
  AvailabilityWindowRecord,
  JobOffer,
  ServiceRequest,
} from './model.js';
import type {
  AppointmentState,
  JobOfferState,
  ServiceRequestState,
} from '../value-objects/vocabulary.js';

/**
 * The DTOs of `contracts/public.ts` (FIX-FUL-001; specification section 8: purpose-built, never
 * persistence entities). Area-level only: no requester, property or diagnostic-case id, no
 * technician position and no ETA (OD-W4-05, OD-W4-06, OD-W4-09 fail closed), and nothing that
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
