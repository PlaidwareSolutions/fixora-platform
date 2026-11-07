import {
  type ContentSecurityOrigins,
  NO_ORIGINS,
  type SignInMethodName,
  type SignInProvider,
} from '@fixora/auth-client';
import { createFixtureSignInProvider } from '@fixora/auth-client/fixture';
import {
  CONTENT_SECURITY_ORIGINS,
  type StytchSignInOptions,
  createStytchSignInProvider,
} from '@fixora/auth-client/stytch';

import type { AuthProviderSetting, ClientSettings } from './settings';

/**
 * The one composition module that maps the configured provider to an adapter (FIX-OPSW-001 D9, D10):
 * the only place in this app that names the identity vendor. Screens see only the port.
 */

/** The founder's staff session length, 8 hours (OD-HO-001-04 item 7), in minutes. */
export const STAFF_SESSION_MINUTES = 8 * 60;

/**
 * The sign-in methods this app offers: the email code, the one method that works live today. No
 * password, passkey or OAuth. The second factor (an authenticator app, FIX-SEC-004) is the
 * adapter's `secondFactor`, kept by the spread below. The adapter keeps every method; adding one
 * back is this one edit.
 */
export const STAFF_OFFERED_METHODS: readonly SignInMethodName[] = Object.freeze(['email_code']);

export interface SignInProviderExtras {
  /** Told when sign-out could not end the session at the provider (the local session is gone anyway). */
  readonly onRevokeFailed?: () => void;
  /** Test seam: the loaded SDK. */
  readonly load?: StytchSignInOptions['load'];
}

/** The provider when sign-in is not configured: it offers nothing and is always signed out. */
const UNAVAILABLE: SignInProvider = Object.freeze({
  name: 'none',
  methods: Object.freeze([]),
  oauthProviders: Object.freeze([]),
  contentSecurityOrigins: NO_ORIGINS,
  restore: () => Promise.resolve('signed_out' as const),
  signIn: () => Promise.resolve({ kind: 'failed' as const, reason: 'not_supported' as const }),
  credential: () => Promise.resolve(undefined),
  signOut: () => Promise.resolve(),
});

export function createSignInProvider(
  settings: ClientSettings,
  storage: Storage | undefined,
  extras: SignInProviderExtras = {},
): SignInProvider {
  switch (settings.authProvider) {
    case 'none':
      return UNAVAILABLE;
    case 'fixture':
      if (settings.appEnv !== 'development') return UNAVAILABLE; // never outside development
      return createFixtureSignInProvider(storage);
    case 'stytch': {
      if (settings.providerPublicToken === undefined) return UNAVAILABLE;
      const provider = createStytchSignInProvider({
        publicToken: settings.providerPublicToken,
        sessionMinutes: STAFF_SESSION_MINUTES,
        passkeyDomain: () => window.location.hostname,
        // FIX-SEC-004 D14 (FIX-OPSW-001 M-1): the staff form never creates a provider user
        createUsers: false,
        ...(extras.onRevokeFailed === undefined ? {} : { onRevokeFailed: extras.onRevokeFailed }),
        ...(extras.load === undefined ? {} : { load: extras.load }),
      });
      return Object.freeze({
        ...provider,
        methods: Object.freeze(provider.methods.filter((m) => STAFF_OFFERED_METHODS.includes(m))),
        oauthProviders: Object.freeze([]),
      });
    }
  }
}

/** The CSP origins of the configured provider, for the proxy; the vendor's come from its adapter. */
export function providerOrigins(setting: AuthProviderSetting): ContentSecurityOrigins {
  return setting === 'stytch' ? CONTENT_SECURITY_ORIGINS : NO_ORIGINS;
}
