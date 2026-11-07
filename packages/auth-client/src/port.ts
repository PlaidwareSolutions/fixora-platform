/**
 * The sign-in port of the Fixora web clients (FIX-HO-001 D3, frozen for FIX-HO-002 and FIX-HO-003).
 *
 * One adapter per provider implements `SignInProvider`; screens and the session controller see
 * only this port, so no screen names a vendor (Constitution section 14). How the credential
 * travels to the API is the adapter's `credential()` plus the API client's credential hook: the
 * transport seam of ADR-0013 (Accepted 2026-11-03). An adapter keeps session material in memory or in the
 * provider's own mechanism, never in `localStorage`, a URL, a log line or an analytics event.
 */

/** The sign-in methods a provider may offer (OD-HO-001-04 item 2; `fixture` is development and tests only). */
export const SIGN_IN_METHODS = Object.freeze([
  'email_code',
  'password',
  'oauth',
  'passkey',
  'fixture',
] as const);
export type SignInMethodName = (typeof SIGN_IN_METHODS)[number];

export const OAUTH_PROVIDERS = Object.freeze(['google', 'apple'] as const);
export type OAuthProviderName = (typeof OAUTH_PROVIDERS)[number];

/** One sign-in step, as the screen asks for it. */
export type SignInRequest =
  | {
      readonly method: 'email_code';
      readonly step: 'send';
      readonly email: string;
      /**
       * Verify the address of the session the person already has (the pending-account screen),
       * instead of signing in by email. Additive (FIX-HO-021); absent keeps the sign-in behaviour.
       */
      readonly attach?: boolean;
    }
  | { readonly method: 'email_code'; readonly step: 'confirm'; readonly code: string }
  | {
      readonly method: 'password';
      /** Absent or `sign_in`: sign an existing account in with its password. */
      readonly step?: 'sign_in';
      readonly email: string;
      readonly password: string;
    }
  /**
   * Sign-up (FIX-HO-021 D2): creates the password, sends a verification code to the address whether
   * or not the account was new, and leaves **no** session. The answer is `code_sent` either way, so
   * a sign-up never tells a known address from an unknown one; the code is confirmed with the
   * `email_code` `confirm` step. The provider's strength rule answers `weak_password`.
   */
  | {
      readonly method: 'password';
      readonly step: 'sign_up';
      readonly email: string;
      readonly password: string;
    }
  /** Asks for a reset message; answers `reset_sent` for any address (no account enumeration). */
  | { readonly method: 'password'; readonly step: 'reset_start'; readonly email: string }
  /**
   * Sets a new password with the token of the reset message and signs the person in. The token is
   * the caller's to keep in memory only; it is never shown, logged or stored.
   */
  | {
      readonly method: 'password';
      readonly step: 'reset_complete';
      readonly token: string;
      readonly password: string;
    }
  | {
      readonly method: 'oauth';
      readonly step: 'start';
      readonly provider: OAuthProviderName;
      /** The absolute same-origin callback URL the provider returns to (`/auth/callback`). */
      readonly callbackUrl: string;
    }
  | {
      readonly method: 'oauth';
      readonly step: 'complete';
      /** The callback's query string as received; never shown or logged. */
      readonly search: string;
    }
  | { readonly method: 'passkey' }
  | { readonly method: 'fixture'; readonly token: string };

/** Why a step did not sign the person in. Stable values the screens map to copy. */
export type SignInFailureReason =
  | 'invalid'
  | 'expired'
  | 'rate_limited'
  | 'unavailable'
  | 'cancelled'
  | 'not_supported'
  | 'weak_password';

export type SignInOutcome =
  | { readonly kind: 'signed_in' }
  /** A reset message was requested; the same answer for any address. */
  | { readonly kind: 'reset_sent' }
  /** The email code was sent; the screen asks for it next. */
  | { readonly kind: 'code_sent' }
  /** The browser is leaving for the provider (OAuth start); nothing else to do. */
  | { readonly kind: 'redirecting' }
  | {
      readonly kind: 'failed';
      readonly reason: SignInFailureReason;
      /**
       * Only for `weak_password`: the provider's own reason in plain words (Fixora sets no password
       * rule, OD-HO-021-03). Never contains the password; dropped if it would.
       */
      readonly detail?: string;
    };

/** The result of adding a passkey to the signed-in person's account. */
export type RegisterPasskeyOutcome =
  | { readonly kind: 'registered' }
  | { readonly kind: 'failed'; readonly reason: SignInFailureReason };

/** One passkey of the signed-in person: an opaque id and a label. No credential material. */
export interface PasskeyEntry {
  readonly id: string;
  readonly label: string;
}

export type PasskeyListOutcome =
  | { readonly kind: 'listed'; readonly passkeys: readonly PasskeyEntry[] }
  | { readonly kind: 'failed'; readonly reason: SignInFailureReason };

export type RestoreOutcome = 'signed_in' | 'signed_out' | 'unavailable';

/** The origins the app's Content-Security-Policy must allow for this provider (D10); no vendor name elsewhere. */
export interface ContentSecurityOrigins {
  readonly connect: readonly string[];
  readonly frame: readonly string[];
  readonly script: readonly string[];
}

export interface SignInProvider {
  /** A short label for diagnostics (`fixture`, a vendor's adapter name); never a branching key for screens. */
  readonly name: string;
  readonly methods: readonly SignInMethodName[];
  readonly oauthProviders: readonly OAuthProviderName[];
  readonly contentSecurityOrigins: ContentSecurityOrigins;
  /** Resumes the provider's session after a page load, if it has one. */
  restore(): Promise<RestoreOutcome>;
  signIn(request: SignInRequest): Promise<SignInOutcome>;
  /**
   * Adds a passkey to the signed-in person's account (additive after the freeze; absent when the
   * provider cannot). Needs a live session and a user gesture; sign-in with a passkey is `signIn`.
   */
  registerPasskey?(): Promise<RegisterPasskeyOutcome>;
  /** The signed-in person's passkeys (additive, FIX-HO-021); absent when the provider cannot. */
  listPasskeys?(): Promise<PasskeyListOutcome>;
  /** Removes one passkey of the signed-in person (additive, FIX-HO-021). */
  removePasskey?(id: string): Promise<RegisterPasskeyOutcome>;
  /**
   * The email address of the signed-in person, to show on the verification screen and to address
   * the resend (additive, FIX-HO-021). Held in memory or read from the provider's own session;
   * `undefined` when unknown. Never logged, stored or sent anywhere by Fixora.
   */
  accountEmail?(): string | undefined;
  /**
   * A stable, non-secret id of the signed-in person at the provider (additive after the freeze;
   * absent when the provider cannot tell). The session controller compares it before and after an
   * in-place re-sign-in, so a different person never inherits the first person's screen. Never
   * shown, logged or sent anywhere.
   */
  subject?(): string | undefined;
  /** The credential for the next API request, refreshed by the provider as needed; `undefined` when signed out. */
  credential(): Promise<string | undefined>;
  /** Ends the session at the provider and clears every copy the adapter holds. Never throws. */
  signOut(): Promise<void>;
}

export const NO_ORIGINS: ContentSecurityOrigins = Object.freeze({
  connect: Object.freeze([]),
  frame: Object.freeze([]),
  script: Object.freeze([]),
});
