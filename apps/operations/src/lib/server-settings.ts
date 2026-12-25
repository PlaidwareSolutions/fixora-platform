import {
  type StaffAppServerSettings,
  assertProviderOverrideAllowed,
  loadStaffAppKeys,
  staffAppEdgeAccess,
  staffAppServerSettings,
} from '@fixora/platform-auth-stytch/staff-app';
import { loadServerConfig } from '@fixora/platform-config';
import { loadPublicConfig } from '@fixora/platform-config/public';

import { operationsPublicSection } from './public-config';
import { type ClientSettings, clientSettingsFrom } from './settings';

/**
 * Loads the runtime and public configuration at request time (the root layout and the proxy are
 * dynamic, so `next build` loads nothing) and derives the browser settings and, with the identity
 * provider, the server half of the backend-for-frontend (FIX-SEC-005 D7, D12) through the shared
 * `@fixora/platform-auth-stytch/staff-app`. A misconfiguration throws, naming keys and never values.
 * Server-only: nothing here but `ClientSettings` reaches the browser.
 */

export interface ServerSettings {
  readonly client: ClientSettings;
  /** Present only with the identity provider. */
  readonly staffSession?: StaffAppServerSettings;
}

export function loadServerSettings(
  source: Record<string, string | undefined> = process.env,
): ServerSettings {
  const { config: server } = loadServerConfig({ source, sections: [] });
  const keys = loadStaffAppKeys(source);
  const { config } = loadPublicConfig({ source, sections: [operationsPublicSection] });
  const client = clientSettingsFrom({
    PUBLIC_APP_ENV: config.runtime.PUBLIC_APP_ENV,
    PUBLIC_API_BASE_URL: config.operations.PUBLIC_API_BASE_URL,
    PUBLIC_AUTH_PROVIDER: config.operations.PUBLIC_AUTH_PROVIDER,
    PUBLIC_EVIDENCE_ORIGIN: config.operations.PUBLIC_EVIDENCE_ORIGIN,
    PUBLIC_CONTRACTOR_APP_ORIGIN: config.operations.PUBLIC_CONTRACTOR_APP_ORIGIN,
    STAFF_APP_ORIGIN: keys.STAFF_APP_ORIGIN,
    SERVICE_VERSION: server.runtime.SERVICE_VERSION,
  });
  // M10 (review MINOR-1): refused on any deployed service, provider selected or not
  assertProviderOverrideAllowed(source, server.runtime.APP_ENV, keys.STAFF_PROVIDER_API_ORIGIN);
  if (!client.sameOriginApi || client.apiBaseUrl === undefined) return { client };
  return {
    client,
    staffSession: staffAppServerSettings({
      source,
      appEnv: server.runtime.APP_ENV,
      origin: client.apiBaseUrl,
      apiOrigin: config.operations.PUBLIC_API_BASE_URL ?? '',
      providerApiOrigin: keys.STAFF_PROVIDER_API_ORIGIN,
    }),
  };
}

export function loadClientSettings(
  source: Record<string, string | undefined> = process.env,
): ClientSettings {
  return loadServerSettings(source).client;
}

/**
 * The edge check of the request hook (ADR-0015 decision 2; FIX-SEC-005 Part 3): `undefined` when
 * the request carries the edge's valid assertion (or the check is off, which only a local
 * Development run is), else the refusal to answer with. Read here so the request hook, like every
 * other module, reaches the platform composition through this loader alone.
 */
export function edgeAccessRefusal(headers: Headers): Promise<Response | undefined> {
  return staffAppEdgeAccess('operations-web', headers);
}
