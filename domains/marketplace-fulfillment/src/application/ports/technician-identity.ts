/**
 * Who a signed-in user is as a technician (FIX-FUL-002 plan section 8; ADR-0011 S2, S6). Identity
 * resolves PER RESOURCE (lead ruling, fix round): a user may hold working technician rows at several
 * companies, so the port returns ALL of them and each command asks "is this offer's, assignment's or
 * appointment's technician one of MINE", never "which single technician am I". The technician id of a
 * technician command is NEVER a body field (guard G-10). An empty list means the user is no
 * technician. A rejection is "unavailable" and fails closed (the caller's transaction rolls back, the
 * retryable port error); no default says yes.
 */
export interface TechnicianIdentityPort {
  /** The ids of the user's working technician rows (`ACTIVE` or `SUSPENDED`), possibly several. */
  techniciansOfUser(userId: string): Promise<readonly string[]>;
  /** The user a technician row belongs to, `null` while it has none or the technician is unknown. */
  userOfTechnician(technicianId: string): Promise<string | null>;
}

/** The fail-closed composition until an adapter exists: every call rejects (S6). */
export const UNAVAILABLE_TECHNICIAN_IDENTITY: TechnicianIdentityPort = Object.freeze({
  techniciansOfUser: () => Promise.reject(new Error('no technician identity source is composed')),
  userOfTechnician: () => Promise.reject(new Error('no technician identity source is composed')),
});
