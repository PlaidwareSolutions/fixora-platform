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
  /** When Fulfillment ended the assignment; `null` while it is live. */
  readonly endedAt: Date | null;
  /**
   * Why Fulfillment ended it, as Fulfillment states it (FIX-FUL-008), `null` while live. Only
   * `STAFF_TAKEOVER` (the GAP-2 takeover, founder round 17) matters here: rule N supersedes on it and
   * on nothing else (`ASSIGNMENT_ENDED_BY_TAKEOVER`).
   */
  readonly endReason: string | null;
  /** The Fulfillment state of the assignment's service request, as read. */
  readonly serviceRequestState: string;
  readonly liveAppointment: LiveAppointmentFact | null;
}

/** Who a service request belongs to: the homeowner who made it and the property it is about. */
export interface RequestParties {
  readonly serviceRequestId: string;
  readonly propertyId: string;
  readonly requesterUserId: string;
  /**
   * G-SVC-006-1: the geography path Fulfillment stored when the request was booked (country, state,
   * market, region as far as they are known), so a policy version of that area applies to the job.
   * `null`: the area is not known.
   */
  readonly geography: Readonly<Record<string, string>> | null;
  /** C-10: the trade the request was booked for, as Supply's code. */
  readonly tradeCode: string;
}

export interface ServiceFulfillmentPort {
  /** `null` for an unknown assignment. */
  assignment(assignmentId: string): Promise<AssignmentContext | null>;
  /** `null` for an unknown service request. */
  request(serviceRequestId: string): Promise<RequestParties | null>;
}
