import { NO_ORIGINS, type SignInMethodName, type SignInProvider } from '@fixora/auth-client';
import { createFixtureSignInProvider } from '@fixora/auth-client/fixture';
import { createServerSessionSignInProvider } from '@fixora/auth-client/server-session';

import type { ClientSettings } from './settings';

/**
 * The one browser composition module that maps the configured provider to an adapter (FIX-OPSW-001
 * D9, D10). With the identity provider the browser composes the server-session adapter of the
 * backend-for-frontend (FIX-SEC-005 D11, D12): it talks only to this application's own `/session`
 * routes, holds no token and loads no vendor SDK; the vendor's calls are made by this application's
 * server (`server/staff-session.ts`). Screens see only the port.
 */

/**
 * The sign-in methods this app offers: the email code, the one method that works live today. No
 * password, passkey or OAuth. The second factor (an authenticator app, FIX-SEC-004) is the
 * adapter's `secondFactor`, kept by the spread below.
 */
export const STAFF_OFFERED_METHODS: readonly SignInMethodName[] = Object.freeze(['email_code']);

export interface SignInProviderExtras {
  /** Told when sign-out could not end the session at the provider (the local session is gone anyway). */
  readonly onRevokeFailed?: () => void;
  /** Test seam: the browser's fetch for the server-session adapter. */
  readonly fetch?: typeof globalThis.fetch;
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
      if (!settings.sameOriginApi) return UNAVAILABLE;
      const provider = createServerSessionSignInProvider({
        ...(extras.onRevokeFailed === undefined ? {} : { onRevokeFailed: extras.onRevokeFailed }),
        ...(extras.fetch === undefined ? {} : { fetch: extras.fetch }),
      });
      return Object.freeze({
        ...provider,
        methods: Object.freeze(provider.methods.filter((m) => STAFF_OFFERED_METHODS.includes(m))),
        oauthProviders: Object.freeze([]),
      });
    }
  }
}
