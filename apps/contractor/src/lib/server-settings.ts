import { loadServerConfig } from '@fixora/platform-config';
import { loadPublicConfig } from '@fixora/platform-config/public';

import { contractorPublicSection } from './public-config';
import { type ClientSettings, clientSettingsFrom } from './settings';

/**
 * Loads the runtime and public configuration at request time (the root layout and the proxy are
 * dynamic, so `next build` loads nothing) and derives the browser settings. A misconfiguration
 * throws: the app refuses to serve rather than run with a wrong provider or API origin.
 */
export function loadClientSettings(
  source: Record<string, string | undefined> = process.env,
): ClientSettings {
  const { config: server } = loadServerConfig({ source, sections: [] });
  const { config } = loadPublicConfig({ source, sections: [contractorPublicSection] });
  return clientSettingsFrom({
    PUBLIC_APP_ENV: config.runtime.PUBLIC_APP_ENV,
    PUBLIC_API_BASE_URL: config.contractor.PUBLIC_API_BASE_URL,
    PUBLIC_AUTH_PROVIDER: config.contractor.PUBLIC_AUTH_PROVIDER,
    PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN: config.contractor.PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN,
    PUBLIC_SESSION_MINUTES: config.contractor.PUBLIC_SESSION_MINUTES,
    PUBLIC_STORAGE_ORIGIN: config.contractor.PUBLIC_STORAGE_ORIGIN,
    PUBLIC_TECHNICIAN_APP_ORIGIN: config.contractor.PUBLIC_TECHNICIAN_APP_ORIGIN,
    SERVICE_VERSION: server.runtime.SERVICE_VERSION,
  });
}
