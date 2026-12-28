import { loadServerConfig } from '@fixora/platform-config';
import { loadPublicConfig } from '@fixora/platform-config/public';

import { homeownerPublicSection } from './public-config';
import { readBuildId, readBuiltAt } from './pwa/server-identity';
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
  const { config } = loadPublicConfig({ source, sections: [homeownerPublicSection] });
  return clientSettingsFrom({
    PUBLIC_APP_ENV: config.runtime.PUBLIC_APP_ENV,
    PUBLIC_API_BASE_URL: config.homeowner.PUBLIC_API_BASE_URL,
    PUBLIC_AUTH_PROVIDER: config.homeowner.PUBLIC_AUTH_PROVIDER,
    PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN: config.homeowner.PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN,
    PUBLIC_STORAGE_ORIGIN: config.homeowner.PUBLIC_STORAGE_ORIGIN,
    PUBLIC_LABEL_PHOTO: config.homeowner.PUBLIC_LABEL_PHOTO,
    SERVICE_VERSION: server.runtime.SERVICE_VERSION,
    BUILD_ID: readBuildId(),
    DEPLOYED_AT: readBuiltAt(),
    BUILT_RUNTIME: source.NODE_ENV === 'production',
  });
}
