import { type NextRequest, NextResponse } from 'next/server';

import { securityHeaders } from './lib/security-headers';
import { loadClientSettings } from './lib/server-settings';
import { providerOrigins } from './lib/sign-in-provider';

/**
 * The request hook of the technician app (FIX-TECH-001 D1; Next 16's `proxy`): a fresh nonce per
 * request, the CSP set on the forwarded request (so the renderer applies the nonce to its inline
 * scripts) and on the response, with the other security headers and `Cache-Control: no-store` on
 * every page. `/health`, `/sw.js` and the static assets are excluded by the matcher.
 */
export function proxy(request: NextRequest): NextResponse {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const settings = loadClientSettings();
  const headers = securityHeaders({
    nonce,
    apiOrigin: settings.apiBaseUrl,
    provider: providerOrigins(settings.authProvider),
    storageOrigin: settings.storageOrigin,
    developmentRuntime: process.env.NODE_ENV === 'development',
  });
  const forwarded = new Headers(request.headers);
  forwarded.set('content-security-policy', headers['content-security-policy'] ?? '');
  const response = NextResponse.next({ request: { headers: forwarded } });
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}

export const config = {
  // FIX-TECH-015 D2: `/sw.js` sets its own headers (a worker CSP, `no-store`) in its route handler
  matcher: [{ source: '/((?!health$|sw\\.js$|_next/static|_next/image|favicon\\.ico).*)' }],
};
