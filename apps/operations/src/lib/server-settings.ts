import { loadServerConfig } from '@fixora/platform-config';
import { loadPublicConfig } from '@fixora/platform-config/public';

import { operationsPublicSection } from './public-config';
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
  const { config } = loadPublicConfig({ source, sections: [operationsPublicSection] });
  return clientSettingsFrom({
    PUBLIC_APP_ENV: config.runtime.PUBLIC_APP_ENV,
    PUBLIC_API_BASE_URL: config.operations.PUBLIC_API_BASE_URL,
    PUBLIC_AUTH_PROVIDER: config.operations.PUBLIC_AUTH_PROVIDER,
    PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN: config.operations.PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN,
    PUBLIC_EVIDENCE_ORIGIN: config.operations.PUBLIC_EVIDENCE_ORIGIN,
    SERVICE_VERSION: server.runtime.SERVICE_VERSION,
  });
}
