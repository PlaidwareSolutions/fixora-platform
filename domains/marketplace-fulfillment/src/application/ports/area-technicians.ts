/**
 * The technicians staff may choose from for a request nobody could be matched with (`ListTechniciansForRequest`;
 * ADR-0011 S2, S6). Supply answers who works in the trade and area, by its own rule, and the name of
 * their company; it names no person. The API composition implements it over Supply's public facade on the
 * decision pool. Whether a technician may take the job is not its question (`CandidatePoolPort`). A
 * rejection means "could not be read"; it is never "nobody".
 */
export interface AreaTechnician {
  readonly technicianId: string;
  readonly companyName: string;
}

export interface AreaTechniciansPort {
  /** In Supply's order, at most `limit`; `null` for a trade Supply does not hold. */
  techniciansForArea(
    area: {
      readonly tradeCode: string;
      readonly serviceRegionId: string | null;
      readonly postalCode: string | null;
    },
    limit: number,
  ): Promise<{ readonly technicians: readonly AreaTechnician[]; readonly more: boolean } | null>;
}
