import type { Appointment, Assignment, JobOffer, ServiceRequest } from './model.js';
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
