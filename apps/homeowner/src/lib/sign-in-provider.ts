import {
  type ContentSecurityOrigins,
  NO_ORIGINS,
  type OAuthProviderName,
  type SignInMethodName,
  type SignInProvider,
  type SignInRequest,
} from '@fixora/auth-client';
import { createFixtureSignInProvider } from '@fixora/auth-client/fixture';
import {
  CONTENT_SECURITY_ORIGINS,
  type StytchSignInOptions,
  createStytchSignInProvider,
} from '@fixora/auth-client/stytch';

import { ROUTES } from './routes';
import type { AuthProviderSetting, ClientSettings } from './settings';

/**
 * The one composition module that maps the configured provider to an adapter (FIX-HO-001 D3, D16):
 * the only place in this app that names the identity vendor. Screens see only the port.
 */

/** The founder's homeowner session length, 30 days (OD-HO-001-04 item 7), in minutes. */
export const HOMEOWNER_SESSION_MINUTES = 30 * 24 * 60;

/**
 * The sign-in methods this app offers (FIX-HO-001 review 3, FIX-HO-021). The email code, the
 * password (sign-up with email verification, sign-in and reset) and the passkey (sign-in, and
 * registration on `/account/passkeys`) each have a screen that works end to end; `OFFERED_SCREENS`
 * names it and a test fails when a method is offered without one. Google and Apple stay out (founder
 * decision of 2026-11-07, OD-HO-021-01: their credentials and, for Apple, a paid membership do not
 * exist); the adapter keeps both. The app accepts only the sign-in methods it offers.
 *
 * Before an outside provider is offered here: its return to `/auth/callback` is accepted only for a
 * sign-in that this browser started, with a test; then this edit and the provider setting.
 */
export interface OfferedMethods {
  readonly methods: readonly SignInMethodName[];
  readonly oauthProviders: readonly OAuthProviderName[];
}

/** The screen that makes each method usable end to end; a method with no row here may not be offered. */
export const OFFERED_SCREENS: Readonly<Record<SignInMethodName, readonly string[]>> = Object.freeze(
  {
    email_code: ['/sign-in'],
    password: ['/sign-in', '/sign-up', '/forgot-password', '/reset-password', '/account/pending'],
    passkey: ['/sign-in', '/account/passkeys'],
    oauth: [],
    fixture: ['/sign-in'],
  },
);

export const HOMEOWNER_OFFERED: OfferedMethods = Object.freeze({
  methods: Object.freeze(['email_code', 'password', 'passkey'] as const),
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

/**
 * Whether the app offers what this request asks for. An outside sign-in is offered by its provider
 * name; its return names none, so it counts only while at least one is offered.
 */
function offers(request: SignInRequest, offered: OfferedMethods): boolean {
  if (request.method === 'fixture') return true;
  if (request.method !== 'oauth') return offered.methods.includes(request.method);
  return request.step === 'start'
    ? offered.oauthProviders.includes(request.provider)
    : offered.oauthProviders.length > 0;
}

/**
 * Narrows a provider to the offered methods, in what it lists and in what it accepts; the fixture
 * method is a development stand-in and stays.
 */
function restrict(provider: SignInProvider, offered: OfferedMethods): SignInProvider {
  return Object.freeze({
    ...provider,
    methods: Object.freeze(
      provider.methods.filter((m) => m === 'fixture' || offered.methods.includes(m)),
    ),
    oauthProviders: Object.freeze(
      provider.oauthProviders.filter((name) => offered.oauthProviders.includes(name)),
    ),
    signIn: (request: SignInRequest) =>
      offers(request, offered)
        ? provider.signIn(request)
        : Promise.resolve({ kind: 'failed' as const, reason: 'not_supported' as const }),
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
 * The SDK stand-in of the browser end-to-end tests (FIX-HO-021 D10): read from one global, and only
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
      if (settings.providerPublicToken === undefined) return UNAVAILABLE;
      const load = loadOf(settings, extras);
      return restrict(
        createStytchSignInProvider({
          publicToken: settings.providerPublicToken,
          sessionMinutes: HOMEOWNER_SESSION_MINUTES,
          // read when a passkey is used: this runs during the server render, where there is no window
          passkeyDomain: () => window.location.hostname,
          // where the reset message links to; read when a reset is asked for (no window at render)
          resetPasswordUrl: () => `${window.location.origin}${ROUTES.resetPassword}`,
          ...(extras.onRevokeFailed === undefined ? {} : { onRevokeFailed: extras.onRevokeFailed }),
          ...(load === undefined ? {} : { load }),
        }),
        extras.offered ?? HOMEOWNER_OFFERED,
      );
    }
  }
}

/** The CSP origins of the configured provider, for the proxy (D10); the vendor's come from its adapter. */
export function providerOrigins(setting: AuthProviderSetting): ContentSecurityOrigins {
  return setting === 'stytch' ? CONTENT_SECURITY_ORIGINS : NO_ORIGINS;
}
