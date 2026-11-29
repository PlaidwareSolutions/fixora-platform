import { type NextRequest, NextResponse } from 'next/server';

import { NO_ORIGINS } from '@fixora/auth-client';

// the headers entry only: the proxy's import graph holds no 'use client' React module
import { securityHeaders } from '@fixora/staff-shell/security-headers';
import { loadClientSettings } from './lib/server-settings';

/**
 * The request hook of the operations app (FIX-OPSW-001 D11; Next 16's `proxy`): a fresh nonce per
 * request, the CSP set on the forwarded request (so the renderer applies the nonce to its inline
 * scripts) and on the response, with the other security headers and `Cache-Control: no-store` on
 * every page. `/health` and the static assets are excluded by the matcher.
 */
export function proxy(request: NextRequest): NextResponse {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const settings = loadClientSettings();
  const headers = securityHeaders({
    nonce,
    // FIX-SEC-005 D12: with the backend-for-frontend the browser calls only this origin ('self')
    apiOrigin: settings.sameOriginApi ? undefined : settings.apiBaseUrl,
    evidenceOrigin: settings.evidenceOrigin,
    // no adapter of this app loads a vendor script or calls a vendor origin from the browser
    provider: NO_ORIGINS,
    developmentRuntime: process.env.NODE_ENV === 'development',
  });
  const forwarded = new Headers(request.headers);
  forwarded.set('content-security-policy', headers['content-security-policy'] ?? '');
  const response = NextResponse.next({ request: { headers: forwarded } });
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}

export const config = {
  // `/health` itself only: `/health/` redirects to it, and `/healthzzz`, `/health-check` and `/health/x` carry the headers
  matcher: [{ source: '/((?!health$|_next/static|_next/image|favicon\\.ico).*)' }],
};
