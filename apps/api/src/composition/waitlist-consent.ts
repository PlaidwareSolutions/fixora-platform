import type { CustomerIdentityFacade } from '@fixora/domain-customer-identity';
import type {
  WaitlistConsentPort,
  WaitlistConsentStatus,
} from '@fixora/domain-home-intelligence/application';

/**
 * The composition-root adapter of Home Intelligence's waitlist-consent port (FIX-HOME-006 decision
 * D8; ADR-0011 S2, S6, P1, P2): it calls Customer & Identity's `getEffectiveConsent`, a facade the
 * bootstrap builds over the **decision** pool, so a request that holds a request-pool connection
 * never waits on the request pool again, and a saturated decision pool rejects within its acquire
 * bound. The facade makes no cross-domain call of its own (depth 1, P2). The `waitlist` row (the
 * fifth FD-14 consent type, OD-0011-3) maps `GRANTED` to granted and `WITHDRAWN` or `NOT_GRANTED` to
 * not granted; a missing row or any other status is unknown and rejects, so the command fails
 * closed. Nothing is cached: every call reads current data.
 */

/** The consent type key Customer & Identity seeds for the waitlist (`0007`; OD-0011-3). */
export const WAITLIST_CONSENT_TYPE = 'waitlist';

export type EffectiveConsentReader = Pick<CustomerIdentityFacade, 'getEffectiveConsent'>;

export function createWaitlistConsentAdapter(facade: EffectiveConsentReader): WaitlistConsentPort {
  return Object.freeze({
    async readWaitlistConsent(userId: string): Promise<WaitlistConsentStatus> {
      const view = await facade.getEffectiveConsent(userId);
      const row = view.consents.find((consent) => consent.consentType === WAITLIST_CONSENT_TYPE);
      if (row === undefined) {
        throw new Error('the effective consents hold no waitlist row; the answer is unknown');
      }
      if (row.status === 'GRANTED') return 'GRANTED';
      if (row.status === 'WITHDRAWN' || row.status === 'NOT_GRANTED') return 'NOT_GRANTED';
      throw new Error('the waitlist consent status is not one this adapter knows');
    },
  });
}
