import type { BearerCredential } from '../credential.js';

/**
 * The server-held sign-in port of the staff backend-for-frontend (FIX-SEC-005 D9; ADR-0013, option C
 * amendment of 2026-11-07). The Next.js server of a staff application holds the provider session and
 * calls the identity provider's backend through one adapter that implements this port; the browser
 * holds only an HttpOnly cookie. Vendor-neutral: no vendor name, field or error type passes it. Every
 * token travels wrapped in `BearerCredential`, which redacts itself in every implicit conversion.
 */

/** Why a provider step did not succeed; the values of the client port (`@fixora/auth-client`). */
export type ServerSignInFailureReason =
  'invalid' | 'expired' | 'rate_limited' | 'unavailable' | 'not_supported';

export interface ServerSignInFailure {
  readonly kind: 'failed';
  readonly reason: ServerSignInFailureReason;
}

/** A live provider session as the layer keeps it. */
export interface ProviderSession {
  /**
   * The provider's id of the session, which tells whether a later answer is about the same one; never
   * shown to the browser. Absent when the provider did not name it.
   */
  readonly id?: string;
  /** The provider's id of the person: integration metadata, never shown to the browser as is. */
  readonly subject: string;
  /** The long-lived session token, used only to renew the bearer, add a factor and revoke. */
  readonly sessionToken: BearerCredential;
  /** The short-lived credential the API receives as `Authorization: Bearer`. */
  readonly bearer: BearerCredential;
  /** When the provider started the session (epoch milliseconds); a later factor does not move it. */
  readonly startedAt: number;
}

export type SendEmailCodeOutcome =
  | {
      readonly kind: 'sent';
      /**
       * The provider's handle of this attempt, needed to check the code; absent when the address is
       * unknown to the provider, which the person is never told (no account enumeration): the code
       * step then fails as `invalid`.
       */
      readonly attempt?: BearerCredential;
    }
  | ServerSignInFailure;

export type SessionOutcome =
  { readonly kind: 'signed_in'; readonly session: ProviderSession } | ServerSignInFailure;

export type RefreshOutcome =
  | { readonly kind: 'active'; readonly session: ProviderSession }
  /** The provider no longer knows the session, or it expired: the layer forgets it. */
  | { readonly kind: 'ended' }
  | { readonly kind: 'failed'; readonly reason: 'unavailable' };

export type ServerSecondFactorStatus = 'enrolled' | 'not_enrolled' | 'unknown';

/**
 * What an enrolment returns, shown once to the person and never logged or stored: the shared
 * secret, its QR image as a `data:image/png;base64,` URL when the provider gave one, the recovery codes.
 */
export interface ServerEnrolment {
  readonly secret: string;
  readonly qrImage?: string;
  readonly recoveryCodes: readonly string[];
}

export type StartEnrolmentServerOutcome =
  { readonly kind: 'started'; readonly enrolment: ServerEnrolment } | ServerSignInFailure;

export interface ServerSignInProvider {
  /** A short label for diagnostics; never a branching key. */
  readonly name: string;
  /** Sends a one-time code to the address; never creates a provider user (FIX-SEC-004 D14). */
  sendEmailCode(email: string): Promise<SendEmailCodeOutcome>;
  /** Checks the code of an attempt and starts a staff session of the founder's length. */
  confirmEmailCode(attempt: BearerCredential, code: string): Promise<SessionOutcome>;
  /** Re-checks a session at the provider and renews its bearer; never extends the session. */
  refresh(sessionToken: BearerCredential): Promise<RefreshOutcome>;
  /** Whether the person has a verified authenticator; `unknown` when the provider cannot say. */
  secondFactorStatus(subject: string): Promise<ServerSecondFactorStatus>;
  /** Starts an authenticator enrolment; refused when the person already has a verified one. */
  startEnrolment(subject: string): Promise<StartEnrolmentServerOutcome>;
  /** Adds an authenticator code to the session (an enrolment's first code or a challenge). */
  authenticateTotp(
    subject: string,
    sessionToken: BearerCredential,
    code: string,
  ): Promise<SessionOutcome>;
  /** Ends the session at the provider; `false` when it could not. Never throws. */
  revoke(sessionToken: BearerCredential): Promise<boolean>;
}
