import type { CustomerIdentityFacade } from '@fixora/domain-customer-identity';
import {
  type ContactFactsPort,
  composeEngagementApplication,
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
 * Engagement's channels are its own vocabulary (`IN_APP`, `EMAIL`); Customer & Identity stores a
 * preference under a free channel key (`0006`): the mapping is fixed here and nowhere else.
 */
export const IDENTITY_CHANNEL_KEYS = Object.freeze({ IN_APP: 'in_app', EMAIL: 'email' } as const);

export type ContactFactsReader = Pick<CustomerIdentityFacade, 'getContactFacts'>;

export function createEngagementContactFactsAdapter(facade: ContactFactsReader): ContactFactsPort {
  return Object.freeze({
    async contactFacts(request: Parameters<ContactFactsPort['contactFacts']>[0]) {
      const channel = IDENTITY_CHANNEL_KEYS[request.channel];
      const view = await facade.getContactFacts(request.userId, { channel, topic: request.topic });
      return Object.freeze({ consent: view.consent, preference: view.preference });
    },
  });
}

export { composeEngagementApplication };
