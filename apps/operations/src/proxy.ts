import { type NextRequest, NextResponse } from 'next/server';

import { NO_ORIGINS } from '@fixora/auth-client';

// the headers entry only: the proxy's import graph holds no 'use client' React module
import { securityHeaders } from '@fixora/staff-shell/security-headers';
import { edgeAccessRefusal, loadClientSettings } from './lib/server-settings';

/**
 * The request hook of the operations app (FIX-OPSW-001 D11; Next 16's `proxy`): a fresh nonce per
 * request, the CSP set on the forwarded request (so the renderer applies the nonce to its inline
 * scripts) and on the response, with the other security headers and `Cache-Control: no-store` on
 * every page, after the edge check (Part 3), which every request passes first. `/health` alone is
 * excluded by the matcher (the hosting platform's own probe does not come through the edge); the
 * static assets pass the edge check and carry no page headers.
 */
/** The paths that carry no page: the edge check applies, the nonce and the page headers do not. */
const STATIC = /^\/(_next\/static|_next\/image|favicon\.ico)(\/|$)/;

export async function proxy(request: NextRequest): Promise<Response> {
  // ADR-0015 decision 2 (FIX-SEC-005 Part 3): first, on every request but `/health`, the edge's
  // assertion; a request that did not come through the edge's identity gate is answered with nothing
  const refused = await edgeAccessRefusal(request.headers);
  if (refused !== undefined) return refused;
  if (STATIC.test(request.nextUrl.pathname)) return NextResponse.next();
  // `/` has no page of its own (FIX-OPSW-001). The redirect is made here, after the edge check, and
  // not in `next.config.ts`, whose redirects are answered before this hook runs.
  if (request.nextUrl.pathname === '/') {
    const home = request.nextUrl.clone();
    home.pathname = '/ops';
    return NextResponse.redirect(home, 307);
  }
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
  matcher: [{ source: '/((?!health$).*)' }],
};
