/**
 * The port to Customer & Identity for organization membership (ADR-0011 S2; FIX-ID-007 hand-off
 * H-1; FIX-SUP-002 decision D2). A decider's scope is the list of contractors the person acts for:
 * every active membership, whatever the role is called, and an empty list means "acts for nobody".
 * The composition adapter calls the Identity facade `getOrganizationMemberships`. A rejection is
 * read by the command as an unknown scope, which refuses (FIX-SUP-003 G-3, ADR-0011 S6).
 */
export interface DeciderScopePort {
  contractorIdsOf(userId: string): Promise<readonly string[]>;
}
