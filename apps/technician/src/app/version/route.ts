import { identityDocument, identityOfSettings } from '../../lib/pwa/identity';
import { loadClientSettings } from '../../lib/server-settings';

/**
 * `GET /version` (FIX-TECH-015 D9; Client Experience Standard section 11): the build identity as
 * JSON, for support and for checking which build is live. Nothing personal and nothing secret: the
 * version and build id already travel on every API request. Never cached.
 */
export const dynamic = 'force-dynamic';

export function GET(): Response {
  return Response.json(identityDocument(identityOfSettings(loadClientSettings())), {
    headers: { 'cache-control': 'no-store' },
  });
}
