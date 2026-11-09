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
 * The one composition module that maps the configured provider to an adapter (FIX-CON-001 D-1):
 * the only place in this app that names the identity vendor. Screens see only the port.
 */

/**
 * The sign-in methods this app offers (FIX-CON-001 D-6). Only the email code has a screen that works
 * end to end here (`/sign-in`); password sign-in would need sign-up, verification and reset screens and
 * a passkey needs a registration screen, and none exists in this app. `OFFERED_SCREENS` names the
 * screen of each method and a test fails when a method is offered without one. Google and Apple stay
 * out (founder decision of 2026-11-07, OD-HO-021-01).
 */
export interface OfferedMethods {
  readonly methods: readonly SignInMethodName[];
  readonly oauthProviders: readonly OAuthProviderName[];
}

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

export const CONTRACTOR_OFFERED: OfferedMethods = Object.freeze({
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

/**
 * The SDK stand-in of the browser end-to-end tests (as FIX-HO-021 D10): read from one global, and only
 * when `PUBLIC_APP_ENV` is `development` (as for the fixture adapter). A deployed Development
 * environment sets that value too, so this is not a deployment barrier: the seam does nothing unless
 * something has already run script on the page's origin to define the global (plan decision D10).
 * Absent the global, the real SDK loads.
 */
export const TEST_SDK_GLOBAL = '__FIXORA_TEST_SDK__';

function loadOf(
  settings: ClientSettings,
  extras: SignInProviderExtras,
): StytchSignInOptions['load'] | undefined {
  if (extras.load !== undefined) return extras.load;
  if (settings.appEnv !== 'development') return undefined;
  const injected = (globalThis as Record<string, unknown>)[TEST_SDK_GLOBAL];
  if (typeof injected !== 'function') return undefined;
  return () => Promise.resolve({ createStytchHeadlessClient: injected as () => unknown });
}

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
    case 'stytch': {
      // no session length is decided for a contractor administrator (OD-CON-001-01): fail closed
      if (settings.providerPublicToken === undefined || settings.sessionMinutes === undefined)
        return UNAVAILABLE;
      const load = loadOf(settings, extras);
      return restrict(
        createStytchSignInProvider({
          publicToken: settings.providerPublicToken,
          sessionMinutes: settings.sessionMinutes,
          // required by the adapter; no passkey method is offered here (D-6), and no window at render
          passkeyDomain: () => window.location.hostname,
          ...(extras.onRevokeFailed === undefined ? {} : { onRevokeFailed: extras.onRevokeFailed }),
          ...(load === undefined ? {} : { load }),
        }),
        extras.offered ?? CONTRACTOR_OFFERED,
      );
    }
  }
}

/** The CSP origins of the configured provider, for the proxy (D10); the vendor's come from its adapter. */
export function providerOrigins(setting: AuthProviderSetting): ContentSecurityOrigins {
  return setting === 'stytch' ? CONTENT_SECURITY_ORIGINS : NO_ORIGINS;
}
