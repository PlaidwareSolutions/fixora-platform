import { stytchSection, stytchSettingsFrom } from '@fixora/platform-auth-stytch';
import { loadServerConfig } from '@fixora/platform-config';
import { loadPublicConfig } from '@fixora/platform-config/public';

import { operationsPublicSection } from './public-config';
import { runsOnHostingPlatform, staffSessionSection } from './server/staff-session-config';
import { type ClientSettings, clientSettingsFrom } from './settings';

/**
 * Loads the runtime and public configuration at request time (the root layout and the proxy are
 * dynamic, so `next build` loads nothing) and derives the browser settings and, with the identity
 * provider, the server half of the backend-for-frontend (FIX-SEC-005 D7, D12). A misconfiguration
 * throws, naming keys and never values: the app refuses to serve rather than run with a wrong
 * provider, origin or API. Server-only: nothing here but `ClientSettings` reaches the browser.
 */

function loadStytch(source: Record<string, string | undefined>) {
  return loadServerConfig({ source, sections: [stytchSection] }).config.stytch;
}

/** What the operations server needs to hold staff sessions (never sent to the browser). */
export interface StaffSessionServerSettings {
  readonly appEnv: 'development' | 'staging' | 'production';
  /** This application's exact public origin (the CSRF check, D6 and D7). */
  readonly origin: string;
  /** The API origin the server calls. */
  readonly apiOrigin: string;
  /** The loaded `stytch` section (the three keys present; checked here). */
  readonly stytch: ReturnType<typeof loadStytch>;
  /** Development only: the loopback stub of the provider's API (M10). */
  readonly providerApiOrigin?: string;
}

export interface ServerSettings {
  readonly client: ClientSettings;
  /** Present only with the identity provider. */
  readonly staffSession?: StaffSessionServerSettings;
}

export function loadServerSettings(
  source: Record<string, string | undefined> = process.env,
): ServerSettings {
  const { config: server } = loadServerConfig({ source, sections: [staffSessionSection] });
  const { config } = loadPublicConfig({ source, sections: [operationsPublicSection] });
  const client = clientSettingsFrom({
    PUBLIC_APP_ENV: config.runtime.PUBLIC_APP_ENV,
    PUBLIC_API_BASE_URL: config.operations.PUBLIC_API_BASE_URL,
    PUBLIC_AUTH_PROVIDER: config.operations.PUBLIC_AUTH_PROVIDER,
    PUBLIC_EVIDENCE_ORIGIN: config.operations.PUBLIC_EVIDENCE_ORIGIN,
    STAFF_APP_ORIGIN: server.staff_session.STAFF_APP_ORIGIN,
    SERVICE_VERSION: server.runtime.SERVICE_VERSION,
  });
  const providerApiOrigin = server.staff_session.STAFF_PROVIDER_API_ORIGIN;
  // M10 (review MINOR-1): the provider's host is replaced only on a local development process,
  // never on a deployed service, the Development environment's included (it runs APP_ENV=development)
  if (
    providerApiOrigin !== undefined &&
    (server.runtime.APP_ENV !== 'development' || runsOnHostingPlatform(source))
  ) {
    throw new Error(
      'STAFF_PROVIDER_API_ORIGIN is refused on a deployed service and outside APP_ENV=development',
    );
  }
  if (
    client.authProvider !== 'stytch' ||
    !client.sameOriginApi ||
    client.apiBaseUrl === undefined
  ) {
    return { client };
  }
  const stytch = loadStytch(source);
  // the three keys are required together; a missing one names its key, never a value
  stytchSettingsFrom({ ...stytch, AUTH_PROVIDER: 'stytch' }, server.runtime.APP_ENV);
  const apiOrigin = new URL(config.operations.PUBLIC_API_BASE_URL ?? '').origin;
  return {
    client,
    staffSession: Object.freeze({
      appEnv: server.runtime.APP_ENV,
      origin: client.apiBaseUrl,
      apiOrigin,
      stytch,
      ...(providerApiOrigin === undefined ? {} : { providerApiOrigin }),
    }),
  };
}

export function loadClientSettings(
  source: Record<string, string | undefined> = process.env,
): ClientSettings {
  return loadServerSettings(source).client;
}
