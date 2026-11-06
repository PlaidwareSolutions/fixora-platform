import { loadClientSettings } from '../../lib/server-settings';

/**
 * `GET /health` (FIX-OBS-001, decision D7; Deployment Manifest section 6): the process serves
 * requests. FIX-OPSW-001 adds one check: the configuration loads. Every page loads it per request and
 * refuses to serve on a misconfiguration, so a health check that ignored it would call a service
 * that answers every page with an error healthy (review minor 3). A failure says only that, never
 * which key or value. Rendered on each request and never cached.
 */
export const dynamic = 'force-dynamic';

export function GET(): Response {
  try {
    loadClientSettings();
  } catch {
    return Response.json(
      { status: 'misconfigured' },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    );
  }
  return Response.json({ status: 'ok' }, { headers: { 'cache-control': 'no-store' } });
}
