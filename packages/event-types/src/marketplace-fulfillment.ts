/**
 * The registered Marketplace Fulfillment payloads, version 1 (FIX-FUL-004, decisions D-1 to D-6). The
 * machine-readable contracts are `contracts/events/marketplace-fulfillment/*.v1.schema.json`;
 * `@fixora/platform-events` validates a value against them, and these types never make a value
 * trustworthy by themselves. Payloads are facts, not rows (Canonical Event Catalog sections 10 and
 * 14): identifiers, closed statuses, a count and instants. Never an address, a postal code, a name,
 * a phone number, coordinates, an availability window or free text (specification section 18).
 */

export interface ServiceRequestedPayloadV1 {
  readonly service_request_id: string;
  /** Customer & Identity id of the homeowner, by reference only. */
  readonly requester_user_id: string;
  /** Home Intelligence property id, by reference only. */
  readonly property_id: string;
  /** Diagnosis case id, by reference only. */
  readonly diagnostic_case_id: string;
  readonly trade_code: string;
  readonly service_region_id: string | null;
  readonly state: 'CREATED';
  readonly requested_at: string;
}

export interface MatchingStartedPayloadV1 {
  readonly service_request_id: string;
  readonly state: 'MATCHING';
}

export interface MatchCandidatesGeneratedPayloadV1 {
  readonly service_request_id: string;
  readonly state: 'OFFERING';
  /** How many eligible candidates were admitted: never who, never in what order. */
  readonly candidate_count: number;
}

interface JobOfferEventPayloadV1 {
  readonly job_offer_id: string;
  readonly service_request_id: string;
  readonly technician_id: string;
}

export interface JobOfferedPayloadV1 extends JobOfferEventPayloadV1 {
  readonly offered_at: string;
  readonly expires_at: string;
}
export interface JobAcceptedPayloadV1 extends JobOfferEventPayloadV1 {
  readonly responded_at: string;
}
export interface JobDeclinedPayloadV1 extends JobOfferEventPayloadV1 {
  readonly responded_at: string;
}
export interface JobOfferExpiredPayloadV1 extends JobOfferEventPayloadV1 {
  readonly expires_at: string;
}

export interface TechnicianAssignedPayloadV1 {
  readonly assignment_id: string;
  readonly service_request_id: string;
  readonly technician_id: string;
  /** `null` for a manual dispatch that made no offer. */
  readonly job_offer_id: string | null;
  readonly assignment_source: 'OFFER_ACCEPTED' | 'MANUAL_DISPATCH';
  readonly assigned_at: string;
}

interface AppointmentEventPayloadV1 {
  readonly appointment_id: string;
  readonly service_request_id: string;
  readonly technician_id: string;
}

export interface AppointmentScheduledPayloadV1 extends AppointmentEventPayloadV1 {
  readonly assignment_id: string;
  readonly window_starts_at: string;
  readonly window_ends_at: string;
}
export interface AppointmentRescheduledPayloadV1 extends AppointmentEventPayloadV1 {
  readonly replacement_appointment_id: string;
  readonly side: 'HOMEOWNER' | 'TECHNICIAN' | 'OPERATIONS';
  readonly rescheduled_at: string;
}
export interface AppointmentCancelledPayloadV1 extends AppointmentEventPayloadV1 {
  readonly cancelled_at: string;
}
export interface TechnicianEnRoutePayloadV1 extends AppointmentEventPayloadV1 {
  readonly en_route_at: string;
}
export interface TechnicianArrivedPayloadV1 extends AppointmentEventPayloadV1 {
  readonly arrived_at: string;
}

export interface ManualDispatchRequiredPayloadV1 {
  readonly service_request_id: string;
  readonly state: 'MANUAL_DISPATCH';
  /** The closed code of the decision record that sent the request to a person. */
  readonly reason_code: string;
  readonly escalated_at: string;
  /**
   * FIX-FUL-008 (optional, additive in v1): present only when the move ended an assignment, the staff
   * takeover; the ended assignment and why it ended.
   */
  readonly ended_assignment_id?: string;
  readonly assignment_end_reason?: 'STAFF_TAKEOVER';
}

/** G-FUL-002-1, Q7a: staff closed the job before its work started. */
export interface ServiceRequestClosedBeforeWorkPayloadV1 {
  readonly service_request_id: string;
  readonly state: 'CANCELLED';
  readonly reason_code: 'HOMEOWNER_NOT_REACHED' | 'HOMEOWNER_ASKED';
  readonly closed_at: string;
}

/** `HOMEOWNER_QUESTION_ASKED` v1 (G-ID-009-4, part 2). */
export interface HomeownerQuestionAskedPayloadV1 {
  readonly service_request_id: string;
  readonly asked_at: string;
}
