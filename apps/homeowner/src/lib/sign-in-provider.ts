import {
  type ContentSecurityOrigins,
  NO_ORIGINS,
  type OAuthProviderName,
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
 * The one composition module that maps the configured provider to an adapter (FIX-HO-001 D3, D16):
 * the only place in this app that names the identity vendor. Screens see only the port.
 */

/** The founder's homeowner session length, 30 days (OD-HO-001-04 item 7), in minutes. */
export const HOMEOWNER_SESSION_MINUTES = 30 * 24 * 60;

/**
 * The sign-in methods this app offers (FIX-HO-001 review 3). The adapter can do more than the
 * screens may offer: a password or a passkey can be used only once a screen creates one (password
 * sign-up with email verification, password reset and passkey registration have no owning
 * requirement yet), and Google and Apple need provider credentials nobody has set up. Email code is
 * the one method that works live today. Adding a method back is this one edit; the adapter keeps
 * every method.
 */
export interface OfferedMethods {
  readonly methods: readonly SignInMethodName[];
  readonly oauthProviders: readonly OAuthProviderName[];
}

export const HOMEOWNER_OFFERED: OfferedMethods = Object.freeze({
  methods: Object.freeze(['email_code'] as const),
  oauthProviders: Object.freeze([] as readonly OAuthProviderName[]),
});

/** What the composition can be told beyond the settings: the offered methods, and test seams. */
export interface SignInProviderExtras {
  readonly offered?: OfferedMethods;
  /** Told when sign-out could not end the session at the provider (the local session is gone anyway). */
  readonly onRevokeFailed?: () => void;
  /** Test seam: the loaded SDK. */
  readonly load?: StytchSignInOptions['load'];
}

/** Narrows a provider to the offered methods; the fixture method is a development stand-in and stays. */
function restrict(provider: SignInProvider, offered: OfferedMethods): SignInProvider {
  return Object.freeze({
    ...provider,
    methods: Object.freeze(
      provider.methods.filter((m) => m === 'fixture' || offered.methods.includes(m)),
    ),
    oauthProviders: Object.freeze(
      provider.oauthProviders.filter((name) => offered.oauthProviders.includes(name)),
    ),
  });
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
      if (settings.appEnv !== 'development') return UNAVAILABLE; // never outside development (AC-13)
      return createFixtureSignInProvider(storage);
    case 'stytch':
      if (settings.providerPublicToken === undefined) return UNAVAILABLE;
      return restrict(
        createStytchSignInProvider({
          publicToken: settings.providerPublicToken,
          sessionMinutes: HOMEOWNER_SESSION_MINUTES,
          // read when a passkey is used: this runs during the server render, where there is no window
          passkeyDomain: () => window.location.hostname,
          ...(extras.onRevokeFailed === undefined ? {} : { onRevokeFailed: extras.onRevokeFailed }),
          ...(extras.load === undefined ? {} : { load: extras.load }),
        }),
        extras.offered ?? HOMEOWNER_OFFERED,
      );
  }
}

/** The CSP origins of the configured provider, for the proxy (D10); the vendor's come from its adapter. */
export function providerOrigins(setting: AuthProviderSetting): ContentSecurityOrigins {
  return setting === 'stytch' ? CONTENT_SECURITY_ORIGINS : NO_ORIGINS;
}
