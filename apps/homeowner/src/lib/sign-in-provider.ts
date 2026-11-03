import { type ContentSecurityOrigins, NO_ORIGINS, type SignInProvider } from '@fixora/auth-client';
import { createFixtureSignInProvider } from '@fixora/auth-client/fixture';
import { CONTENT_SECURITY_ORIGINS, createStytchSignInProvider } from '@fixora/auth-client/stytch';

import type { AuthProviderSetting, ClientSettings } from './settings';

/**
 * The one composition module that maps the configured provider to an adapter (FIX-HO-001 D3, D16):
 * the only place in this app that names the identity vendor. Screens see only the port.
 */

/** The founder's homeowner session length, 30 days (OD-HO-001-04 item 7), in minutes. */
export const HOMEOWNER_SESSION_MINUTES = 30 * 24 * 60;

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
): SignInProvider {
  switch (settings.authProvider) {
    case 'none':
      return UNAVAILABLE;
    case 'fixture':
      if (settings.appEnv !== 'development') return UNAVAILABLE; // never outside development (AC-13)
      return createFixtureSignInProvider(storage);
    case 'stytch':
      if (settings.providerPublicToken === undefined) return UNAVAILABLE;
      return createStytchSignInProvider({
        publicToken: settings.providerPublicToken,
        sessionMinutes: HOMEOWNER_SESSION_MINUTES,
        passkeyDomain: window.location.hostname,
      });
  }
}

/** The CSP origins of the configured provider, for the proxy (D10); the vendor's come from its adapter. */
export function providerOrigins(setting: AuthProviderSetting): ContentSecurityOrigins {
  return setting === 'stytch' ? CONTENT_SECURITY_ORIGINS : NO_ORIGINS;
}
