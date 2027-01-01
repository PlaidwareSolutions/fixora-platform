/**
 * Who a notice is for (FIX-ENG-004 plan D-6, D-7; ADR-0011 S2, S6, P1). The consumed events name a
 * record, not its person (only `PRIVACY_EXPORT_READY` carries a user id), so Engagement reads the
 * record's own person from the owning domain. Declared here in Engagement's vocabulary (manifest
 * ports `DiagnosticCaseOwner`, `ServiceRequestParties`, `RequesterHomes`, `WorkOrderRequest`,
 * `CompanyAdministrators`) and implemented by the
 * composition root over the providers' application lookups on the DECISION pool. `null` is an
 * unknown record; a rejection is the port being unavailable (the delivery retries), never "nobody".
 * The one recipient is the record's own person: household members who did not book are not told
 * (OD-W7-12 question (vi), OD-ENG-004-01). A notice about a company goes to each of its administrators.
 */
export interface NoticeRecipientsPort {
  /** Diagnosis & AI `GetDiagnosticCase`: the user who opened the case. */
  diagnosticCaseOwner(diagnosticCaseId: string): Promise<string | null>;
  /** Marketplace Fulfillment `GetServiceRequest`: the homeowner who made the request. */
  serviceRequestRequester(serviceRequestId: string): Promise<string | null>;
  /**
   * G-ID-009-4: who can answer the question staff asked about a request, now. `userId` is `null` when
   * nobody can: the question is over, or the person who made the request no longer has the home.
   */
  homeownerQuestionAnswerer(
    serviceRequestId: string,
  ): Promise<{ readonly userId: string | null } | null>;
  /**
   * FIX-CON-013 Part 3, Customer & Identity `ListOrganizationAdministrators`: who administers this company now.
   * Empty when nobody does, also for an unknown company.
   */
  companyAdministrators(organizationId: string): Promise<readonly string[]>;
  /** Service Execution `GetWorkOrder`: the service request a work order is for. */
  workOrderServiceRequest(workOrderId: string): Promise<string | null>;
}
