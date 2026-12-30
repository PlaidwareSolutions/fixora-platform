import type { ServiceAddressPort } from '@fixora/domain-marketplace-fulfillment/application';

/** The one query of Home Intelligence that this asks, by its shape (ADR-0011 T1). */
interface ServiceAddressSource {
  readonly getServiceAddressForTechnician: (
    propertyId: string,
  ) => Promise<{ readonly address: string | null }>;
}

/** Home Intelligence's word for a home nobody may be sent to: unknown, or archived. */
const NO_SUCH_HOME = 'HOME_PROPERTY_NOT_FOUND';

/**
 * The address of a job for its assigned technician (OD-W4-09, recommendation A; ADR-0011 S2, P1):
 * Fulfillment's `ServiceAddressPort` over Home Intelligence's own query, which the bootstrap passes on
 * the decision pool. An unknown or archived home has no address to give; every other failure rejects, and
 * Fulfillment then answers its retryable error. `fixora-api` only: no job tells anybody an address.
 */
export function createServiceAddressAdapter(home: ServiceAddressSource): ServiceAddressPort {
  return Object.freeze({
    addressOf: async (propertyId: string) => {
      try {
        return (await home.getServiceAddressForTechnician(propertyId)).address;
      } catch (error) {
        if ((error as { readonly code?: unknown } | null)?.code === NO_SUCH_HOME) return null;
        throw error;
      }
    },
  });
}

/**
 * What the bootstrap adds to the Fulfillment application: nothing at all while the switch is off, so
 * that no address can be read, whatever a later change does with the answer.
 */
export function composeCustomerDisclosure(
  switchedOn: boolean,
  home: ServiceAddressSource,
): { readonly serviceAddresses?: ServiceAddressPort } {
  return switchedOn ? { serviceAddresses: createServiceAddressAdapter(home) } : {};
}
