import { SERVICE_WORKER_ENABLED, identityOfSettings } from '../../lib/pwa/identity';
import { SERVICE_WORKER_HEADERS, serviceWorkerScript } from '../../lib/pwa/sw-script';
import { loadClientSettings } from '../../lib/server-settings';

/**
 * `GET /sw.js` (FIX-HO-018 D2): the service worker, generated per request from this build's
 * identity so every build serves different bytes. `no-store` at every layer (the browser, and
 * Cloudflare, which honours an origin `no-store`); the proxy does not run on it (its matcher), so
 * these are its only headers.
 */
export const dynamic = 'force-dynamic';

export function GET(): Response {
  const identity = identityOfSettings(loadClientSettings());
  return new Response(serviceWorkerScript(identity, { enabled: SERVICE_WORKER_ENABLED }), {
    headers: SERVICE_WORKER_HEADERS,
  });
}
