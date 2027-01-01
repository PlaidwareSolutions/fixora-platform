/**
 * Who has a tie to a job (G-FUL-002-1 step 1; ADR-0011 S2, S6): the facts `EndVisitUnderWay` needs to
 * tell whether a staff member is independent of it, and which technicians may still work. Ids only. The
 * API composition implements it over the public facades of Marketplace Supply and Customer & Identity, on
 * the decision pool. A rejection means "could not be read"; it is never a "no".
 */
export interface JobPartiesPort {
  /** The company and the user of a technician row; `null` when the row is unknown. */
  technician(
    technicianId: string,
  ): Promise<{ readonly contractorId: string; readonly userId: string | null } | null>;
  /** Whether the user has a technician row of any status at this company. */
  isTechnicianOfContractor(contractorId: string, userId: string): Promise<boolean>;
  /** The companies the user is a member of, as an administrator for example, without a technician row. */
  organizationIdsOfUser(userId: string): Promise<readonly string[]>;
  /** The homes the user may access: an owner or a member of the household. */
  propertyIdsOfUser(userId: string): Promise<readonly string[]>;
  /** Which of these technician rows are exactly `ACTIVE`. */
  activeTechniciansAmong(technicianIds: readonly string[]): Promise<readonly string[]>;
}
