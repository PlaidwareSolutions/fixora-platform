import type { CustomerIdentityFacade } from '@fixora/domain-customer-identity';
import type { JobPartiesPort } from '@fixora/domain-marketplace-fulfillment/application';
import type { MarketplaceSupplyFacade } from '@fixora/domain-marketplace-supply';

/**
 * Who has a tie to a job (G-FUL-002-1 step 1; ADR-0011 S2, P1): Fulfillment's `JobPartiesPort` over the
 * facades of Marketplace Supply and Customer & Identity, which the bootstrap passes on the decision pool.
 * Ids only. A failed read rejects, and the command decides what an unknown tie means. `fixora-api` only:
 * the worker ends no visit for staff, so this is not in the composition module that both share.
 */
export function createJobPartiesAdapter(
  supply: Pick<
    MarketplaceSupplyFacade,
    'technicianAffiliation' | 'isTechnicianOfContractor' | 'activeTechniciansAmong'
  >,
  identity: Pick<CustomerIdentityFacade, 'getPropertyAccess' | 'getOrganizationMemberships'>,
): JobPartiesPort {
  return Object.freeze({
    technician: (technicianId: string) => supply.technicianAffiliation(technicianId),
    isTechnicianOfContractor: (contractorId: string, userId: string) =>
      supply.isTechnicianOfContractor(contractorId, userId),
    organizationIdsOfUser: async (userId: string) =>
      (await identity.getOrganizationMemberships(userId)).organizationIds,
    propertyIdsOfUser: async (userId: string) =>
      (await identity.getPropertyAccess(userId)).propertyIds,
    activeTechniciansAmong: (technicianIds: readonly string[]) =>
      supply.activeTechniciansAmong(technicianIds),
  });
}
