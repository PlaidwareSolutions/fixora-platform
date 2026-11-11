/**
 * Who a signed-in user is as a technician (FIX-FUL-002 plan section 8; ADR-0011 S2, S6). The
 * technician id of a technician command is NEVER a body field (guard G-10): the command resolves it
 * from the authenticated user through this port, which the composition root implements over a
 * Supply facade read. `null` means the user is no technician. A rejection is "unavailable" and fails
 * closed (the caller's transaction rolls back, the retryable port error); no default says yes.
 */
export interface TechnicianIdentityPort {
  technicianIdOfUser(userId: string): Promise<string | null>;
}

/** The fail-closed composition until an adapter exists: every call rejects (S6). */
export const UNAVAILABLE_TECHNICIAN_IDENTITY: TechnicianIdentityPort = Object.freeze({
  technicianIdOfUser: () => Promise.reject(new Error('no technician identity source is composed')),
});
