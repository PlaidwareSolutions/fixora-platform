/**
 * What Customer & Identity states about a person, for "independent of the job".
 *
 * OD-SVC-003-04 option D (founder round 25, 2026-11-28; plan section 8, D-R2): the properties a user
 * may access through Customer & Identity, read so the staff close can refuse the household owners and
 * members of the request's property ("independent of the job"). Implemented by the composition root
 * over Customer & Identity's facade `getPropertyAccess` on the decision pool (ADR-0011 R1, S2): an
 * active grant to the user, or to a household of which the user is an active member (owner or
 * member), the fact `work-order.read` is decided on. A rejection is read as unavailable, never as
 * "no property" (ADR-0011 S6).
 *
 * The note of 2026-12-30 on that decision adds the organizations of the user (the facade's
 * `getOrganizationMemberships`), so a member of the technician's company without a technician row is
 * refused too. The same reading of a rejection.
 */
export interface ServicePropertyAccessPort {
  /** The property ids the user may access now, with no cache. */
  propertyIdsOfUser(userId: string): Promise<readonly string[]>;
  /** The organizations (contractor ids) where the user has an active membership, whatever the role. */
  organizationIdsOfUser(userId: string): Promise<readonly string[]>;
}
