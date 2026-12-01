import type { KeyValueStorage } from '../destination.js';
import {
  NO_ORIGINS,
  type RestoreOutcome,
  type SignInOutcome,
  type SignInProvider,
  type SignInRequest,
} from '../port.js';

/**
 * The fixture sign-in adapter (FIX-HO-001 D3): development and tests only. It accepts a token the
 * E2E harness minted for a test principal and presents it as the bearer credential, which the API's
 * test composition verifies with the fake provider of `@fixora/platform-auth/testing`. The token is
 * kept in the tab's `sessionStorage` (per tab, gone when the tab closes, removed at sign-out). The
 * homeowner app composes this adapter only when `PUBLIC_APP_ENV` is `development`; a deployed
 * environment refuses it.
 */

export const FIXTURE_SESSION_KEY = 'fixora.fixture-session';
const FIXTURE_TOKEN = /^fixture-[A-Za-z0-9-]{8,128}$/;
/**
 * The person of a fixture token (FIX-AUTH-CLIENT-RENEWAL-SUBJECT): the E2E control server mints
 * `fixture-<uuid>` and renews it as `fixture-<uuid>-<8 hex>`, keeping the uuid, so a renewal and an
 * in-place sign-in of the same person compare as the same. Any other shape names nobody, and the
 * session controller fails closed. A comparison value only, never authority: the API verifies the token.
 */
const FIXTURE_PERSON =
  /^fixture-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:-[0-9a-f]{8})?$/;

export function fixtureSubject(token: string | undefined): string | undefined {
  return token === undefined ? undefined : FIXTURE_PERSON.exec(token)?.[1];
}

export function isFixtureToken(value: unknown): value is string {
  return typeof value === 'string' && FIXTURE_TOKEN.test(value);
}

export function createFixtureSignInProvider(storage: KeyValueStorage | undefined): SignInProvider {
  let token: string | undefined;
  const read = (): string | undefined => {
    try {
      const value = storage?.getItem(FIXTURE_SESSION_KEY);
      return isFixtureToken(value) ? value : undefined;
    } catch {
      return undefined;
    }
  };
  const forget = (): void => {
    token = undefined;
    try {
      storage?.removeItem(FIXTURE_SESSION_KEY);
    } catch {
      // storage blocked: the in-memory copy is gone either way
    }
  };
  return Object.freeze({
    name: 'fixture',
    methods: Object.freeze(['fixture'] as const),
    oauthProviders: Object.freeze([]),
    contentSecurityOrigins: NO_ORIGINS,
    restore(): Promise<RestoreOutcome> {
      token = read();
      return Promise.resolve(token === undefined ? 'signed_out' : 'signed_in');
    },
    signIn(request: SignInRequest): Promise<SignInOutcome> {
      if (request.method !== 'fixture')
        return Promise.resolve({ kind: 'failed', reason: 'not_supported' });
      if (!isFixtureToken(request.token))
        return Promise.resolve({ kind: 'failed', reason: 'invalid' });
      token = request.token;
      try {
        storage?.setItem(FIXTURE_SESSION_KEY, token);
      } catch {
        // memory only for this page
      }
      return Promise.resolve({ kind: 'signed_in' });
    },
    subject: () => fixtureSubject(token),
    credential() {
      return Promise.resolve(token);
    },
    signOut() {
      forget();
      return Promise.resolve();
    },
  });
}
