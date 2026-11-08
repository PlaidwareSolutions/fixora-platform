import { createMarketplaceSupplyFacade } from '@fixora/domain-marketplace-supply';
import type { Database } from '@fixora/platform-database';

/**
 * The organization confirmation of the API (FIX-ID-007; ADR-0012 R9 amendment of 2026-11-07,
 * mechanism (a)): the route resolves the organization a request names from the owning domain's
 * facade and hands it to the authoriser. Here the owner is Marketplace Supply, and the organization
 * is a contractor company (`supply.contractors.id`, OD-SUP-001-02). Customer & Identity never
 * imports Supply and Supply never imports Identity for this: the composition root is the only place
 * both appear, on the decision pool (ADR-0011 P1, S2), before any request transaction opens.
 *
 * `confirm` returns the id when the contractor exists, and `undefined` when it does not (the
 * authoriser then denies, with the same answer as an organization the caller does not belong to).
 * A failed read rejects with the database's own retryable code and is never read as "unknown"
 * (ADR-0011 S6): nothing is granted and nothing is written.
 */
export interface OrganizationConfirmation {
  confirm(candidate: string): Promise<string | undefined>;
}

export function composeOrganizationConfirmation(deps: {
  readonly decisionDatabase: Database;
}): OrganizationConfirmation {
  const supply = createMarketplaceSupplyFacade({ database: deps.decisionDatabase });
  return Object.freeze({
    async confirm(candidate: string): Promise<string | undefined> {
      return (await supply.contractorExists(candidate)) ? candidate : undefined;
    },
  });
}
