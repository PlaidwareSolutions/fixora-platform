import { isUuid } from '../../domain/value-objects/identifiers.js';

/**
 * The waitlist-consent port (FIX-HOME-006 decision D8; ADR-0011 S2, S6, P1): what `JoinWaitlist`
 * needs to decide, in Home Intelligence's own vocabulary. Joining keeps the homeowner's ZIP code,
 * which needs the fifth FD-14 consent, `waitlist` (FD-14 amendment of 2026-11-02; OD-0011-3). The
 * composition root implements the port over Customer & Identity's `GetEffectiveConsent` facade on
 * the decision pool (`apps/api/src/composition/waitlist-consent.ts`), and the manifest declares it
 * (`ports`). The answer is read at decision time and never cached. A rejection, of any kind,
 * means "unknown": the command fails closed with `HOME_WAITLIST_CONSENT_UNAVAILABLE`.
 */

export const WAITLIST_CONSENT_STATUSES = Object.freeze(['GRANTED', 'NOT_GRANTED'] as const);
export type WaitlistConsentStatus = (typeof WAITLIST_CONSENT_STATUSES)[number];

export interface WaitlistConsentPort {
  /**
   * `GRANTED` when the user's effective waitlist consent is granted; `NOT_GRANTED` when it was
   * never granted or was withdrawn. Rejects when the answer is unknown.
   */
  readWaitlistConsent(userId: string): Promise<WaitlistConsentStatus>;
}

export function isWaitlistConsentPort(value: unknown): value is WaitlistConsentPort {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { readWaitlistConsent?: unknown }).readWaitlistConsent === 'function'
  );
}

/** The consumer's fake (the port contract suite runs it beside the real adapter). */
export interface StaticWaitlistConsent extends WaitlistConsentPort {
  grant(userId: string): void;
  withdraw(userId: string): void;
  /** Every later read rejects with `error`, or answers again when `undefined`. */
  fail(error: Error | undefined): void;
  /** How many reads were made. */
  readonly reads: number;
}

export function createStaticWaitlistConsent(): StaticWaitlistConsent {
  const granted = new Set<string>();
  let failure: Error | undefined;
  let reads = 0;
  return {
    get reads() {
      return reads;
    },
    readWaitlistConsent(userId: string): Promise<WaitlistConsentStatus> {
      reads += 1;
      if (failure !== undefined) return Promise.reject(failure);
      if (!isUuid(userId)) {
        return Promise.reject(new TypeError('readWaitlistConsent: userId must be a uuid'));
      }
      return Promise.resolve(granted.has(userId) ? 'GRANTED' : 'NOT_GRANTED');
    },
    grant(userId: string) {
      granted.add(userId);
    },
    withdraw(userId: string) {
      granted.delete(userId);
    },
    fail(error: Error | undefined) {
      failure = error;
    },
  };
}
