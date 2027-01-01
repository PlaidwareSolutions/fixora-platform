import type { AreaTechniciansPort } from '@fixora/domain-marketplace-fulfillment/application';
import type { MarketplaceSupplyFacade } from '@fixora/domain-marketplace-supply';

/**
 * Who works in the trade and area of a request (ADR-0011 S2, P1): Fulfillment's `AreaTechniciansPort` over
 * Supply's facade, which the bootstrap passes on the decision pool. One read, forwarded as it is; a
 * failure rejects. `fixora-api` only: no job lists technicians for a person.
 */
export function createAreaTechniciansAdapter(
  supply: Pick<MarketplaceSupplyFacade, 'techniciansForArea'>,
): AreaTechniciansPort {
  return Object.freeze({
    techniciansForArea: (
      area: Parameters<AreaTechniciansPort['techniciansForArea']>[0],
      limit: number,
    ) => supply.techniciansForArea(area, limit),
  });
}
