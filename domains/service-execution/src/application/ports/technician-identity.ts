/**
 * Who a signed-in user is as a technician (FIX-SVC-002 plan D-13; the FIX-FUL-002 Part B port, in
 * this domain's vocabulary): every Supply technician row of the user with its status. Implemented by
 * the composition root over the Marketplace Supply facade on the decision pool. A rejection is read
 * as unavailable, never as "no technician" (ADR-0011 S6).
 */
export interface TechnicianRow {
  readonly technicianId: string;
  /** The contractor the row belongs to (review m2: a list is authorised per organization). */
  readonly contractorId: string;
  /** Supply's technician status; only `ACTIVE` may act on a work order (OD-W4-10, fail closed). */
  readonly status: string;
}

export interface ServiceTechnicianPort {
  /**
   * The user's WORKING technician rows only: Supply's `techniciansOfUser` returns `ACTIVE` and
   * `SUSPENDED` rows and omits every other status. Never a test of affiliation.
   */
  techniciansOfUser(userId: string): Promise<readonly TechnicianRow[]>;
  /**
   * OD-SVC-003-02 review MAJOR-1: whether the user holds ANY technician row at the contractor,
   * whatever its status (Supply's `isTechnicianOfContractor`, no status filter; the FIX-RISK-012
   * colleague test). The staff close's independence check reads it.
   */
  isTechnicianOfContractor(contractorId: string, userId: string): Promise<boolean>;
  /**
   * FIX-SVC-005 review M1: the user a technician row belongs to, whatever the row's status (the
   * Supply facade's `technicianAffiliation`); `null` when Supply knows no such row. `userId` is
   * `null` for a row no user has claimed. The independence rule reads it. OD-SVC-003-02 D-5: also
   * the contractor the row belongs to (Supply's affiliation), for the staff close's check that the
   * person holds no technician row at that contractor.
   */
  ownerOfTechnician(technicianId: string): Promise<{
    readonly userId: string | null;
    readonly contractorId: string;
  } | null>;
}
