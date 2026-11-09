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
 * The one composition module that maps the configured provider to an adapter (FIX-TECH-001, the
 * shape of FIX-HO-001 D3 and D16): the only place in this app that names the identity vendor.
 * Screens see only the port.
 */

/** The technician session length, 12 hours (OD-HO-001-04), in minutes. */
export const TECHNICIAN_SESSION_MINUTES = 12 * 60;

/**
 * The sign-in methods this app offers (FIX-TECH-001 M6): only the email code, whose whole flow is
 * the `/sign-in` screen. Password needs sign-up, forgot and reset screens; passkey needs a
 * registration screen; Google and Apple are not offered anywhere yet (OD-HO-021-01). A test fails
 * when a method is offered without a screen in `OFFERED_SCREENS`.
 */
export const TECHNICIAN_OFFERED: readonly SignInMethodName[] = Object.freeze(['email_code']);

/** The screen that makes each method usable end to end; a method with no row here may not be offered. */
export const OFFERED_SCREENS: Readonly<Record<SignInMethodName, readonly string[]>> = Object.freeze(
  {
    email_code: ['/sign-in'],
    password: [],
    passkey: [],
    oauth: [],
    fixture: ['/sign-in'],
  },
);

export interface SignInProviderExtras {
  readonly offered?: readonly SignInMethodName[];
  /** Told when sign-out could not end the session at the provider (the local session is gone anyway). */
  readonly onRevokeFailed?: () => void;
  /** Test seam: the loaded SDK. */
  readonly load?: StytchSignInOptions['load'];
}

/** Narrows a provider to the offered methods; the fixture method is a development stand-in and stays. */
function restrict(provider: SignInProvider, offered: readonly SignInMethodName[]): SignInProvider {
  return Object.freeze({
    ...provider,
    methods: Object.freeze(provider.methods.filter((m) => m === 'fixture' || offered.includes(m))),
    oauthProviders: Object.freeze([]),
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
      if (settings.appEnv !== 'development') return UNAVAILABLE; // never outside development
      return createFixtureSignInProvider(storage);
    case 'stytch': {
      if (settings.providerPublicToken === undefined) return UNAVAILABLE;
      return restrict(
        createStytchSignInProvider({
          publicToken: settings.providerPublicToken,
          sessionMinutes: TECHNICIAN_SESSION_MINUTES,
          // required by the adapter, read only when a passkey is used (none is offered here)
          passkeyDomain: () => window.location.hostname,
          ...(extras.onRevokeFailed === undefined ? {} : { onRevokeFailed: extras.onRevokeFailed }),
          ...(extras.load === undefined ? {} : { load: extras.load }),
        }),
        extras.offered ?? TECHNICIAN_OFFERED,
      );
    }
  }
}

/** The CSP origins of the configured provider, for the proxy; the vendor's come from its adapter. */
export function providerOrigins(setting: AuthProviderSetting): ContentSecurityOrigins {
  return setting === 'stytch' ? CONTENT_SECURITY_ORIGINS : NO_ORIGINS;
}
