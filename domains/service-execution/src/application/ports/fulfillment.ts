/**
 * What Service Execution reads from Marketplace Fulfillment (specification section 11: "Fulfillment
 * for assignment/appointment context"; FIX-SVC-002 plan D-12; ADR-0011 S2). Declared here in this
 * domain's vocabulary and implemented by the composition root over Fulfillment's application
 * lookups, each in its own transaction on the decision pool (P1). Fulfillment stays the authority
 * for the assignment and the visit; nothing here writes it. A rejection is read as unavailable
 * (`SERVICE_PORT_UNAVAILABLE`), never as "no fact" (S6).
 */

/** The live appointment of an assignment: the newest one that is not retired by a reschedule. */
export interface LiveAppointmentFact {
  readonly appointmentId: string;
  /** Fulfillment's appointment state, as read; `dueVisitMoves` decides what it means. */
  readonly state: string;
}

export interface AssignmentContext {
  readonly assignmentId: string;
  readonly serviceRequestId: string;
  readonly technicianId: string;
  /** When Fulfillment made the assignment. */
  readonly assignedAt: Date;
  /**
   * When Fulfillment ended the assignment; `null` while it is live. Fulfillment stores no end reason
   * yet (review M2): the GAP-2 takeover, once built, must expose one.
   */
  readonly endedAt: Date | null;
  /** The Fulfillment state of the assignment's service request, as read. */
  readonly serviceRequestState: string;
  readonly liveAppointment: LiveAppointmentFact | null;
}

/** Who a service request belongs to: the homeowner who made it and the property it is about. */
export interface RequestParties {
  readonly serviceRequestId: string;
  readonly propertyId: string;
  readonly requesterUserId: string;
}

export interface ServiceFulfillmentPort {
  /** `null` for an unknown assignment. */
  assignment(assignmentId: string): Promise<AssignmentContext | null>;
  /** `null` for an unknown service request. */
  request(serviceRequestId: string): Promise<RequestParties | null>;
}
