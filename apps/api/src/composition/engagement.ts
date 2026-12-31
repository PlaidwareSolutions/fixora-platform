import type { CustomerIdentityFacade } from '@fixora/domain-customer-identity';
import {
  type ContactFactsPort,
  IDENTITY_CHANNEL_KEYS,
  composeEngagementApplication,
  createContactFactsAdapter,
  deliveryDrillFrom,
} from '@fixora/domain-engagement/application';

/**
 * The composition-root adapter of Engagement's `ContactFacts` port (FIX-ENG-002 plan D-5; ADR-0011
 * S2, S6, P1, P2): it calls Customer & Identity's `getContactFacts`, a facade the bootstrap builds
 * over the DECISION pool, so a send that holds a request-pool connection never waits on the request
 * pool again, and a saturated decision pool rejects within its bounded acquire wait (the port's
 * timeout: the command reads it as unavailable and sends nothing). The facade makes no cross-domain
 * call of its own (depth 1, P2). Only the public facade (`.`) of Customer & Identity is imported,
 * never its `./application` entry (`composition/engagement.test.ts`). Nothing is cached.
 *
 * Since FIX-ENG-004 (D-16) the channel mapping lives in Engagement's application entry
 * (`createContactFactsAdapter`), so `fixora-api` and `fixora-worker` use one mapping; this module
 * keeps its name and types it to the Customer & Identity facade.
 */
export { IDENTITY_CHANNEL_KEYS };

export type ContactFactsReader = Pick<CustomerIdentityFacade, 'getContactFacts'>;

export function createEngagementContactFactsAdapter(facade: ContactFactsReader): ContactFactsPort {
  return createContactFactsAdapter(facade);
}

export { composeEngagementApplication, deliveryDrillFrom };
