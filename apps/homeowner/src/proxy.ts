import { type NextRequest, NextResponse } from 'next/server';

import { paymentEntryOrigins } from './lib/payment/entry';
import { isPaymentPath, keepsQuery } from './lib/routes';
import { securityHeaders } from './lib/security-headers';
import { loadClientSettings } from './lib/server-settings';
import { providerOrigins } from './lib/sign-in-provider';

/**
 * The request hook of the homeowner app (FIX-HO-001 D10; Next 16's `proxy`): a fresh nonce per
 * request, the CSP set on the forwarded request (so the renderer applies the nonce to its inline
 * scripts) and on the response, with the other security headers and `Cache-Control: no-store` on
 * every page. `/health`, `/sw.js` and the static assets are excluded by the matcher.
 */
/** The one path that may use the camera and microphone. */
const ROUTES_CAPTURE = '/diagnose/capture';
/**
 * The path whose address carries a token (FIX-HO-021 password reset) sends no referrer; so does
 * every path whose query must not be kept (`keepsQuery`: the card provider's return to the payment
 * page, FIX-HO-013 review round 2026-12-01 MAJOR-2), so its own scripts and styles never carry the
 * query in `Referer` before the page removes it.
 */
const ROUTES_TOKEN = '/reset-password';

export function proxy(request: NextRequest): NextResponse {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const settings = loadClientSettings();
  const signIn = providerOrigins(settings.authProvider);
  // FIX-HO-013 Part 2 (P2-7; ADR-0021): the card provider's origins on the payment page only, and
  // never in production, where no card entry is offered
  const card = isPaymentPath(request.nextUrl.pathname)
    ? paymentEntryOrigins(settings.appEnv)
    : undefined;
  const headers = securityHeaders({
    nonce,
    apiOrigin: settings.apiBaseUrl,
    storageOrigin: settings.storageOrigin,
    allowCapture: request.nextUrl.pathname === ROUTES_CAPTURE,
    carriesToken:
      request.nextUrl.pathname === ROUTES_TOKEN || !keepsQuery(request.nextUrl.pathname),
    provider:
      card === undefined
        ? signIn
        : {
            connect: [...signIn.connect, ...card.connect],
            frame: [...signIn.frame, ...card.frame],
            script: [...signIn.script, ...card.script],
          },
    developmentRuntime: process.env.NODE_ENV === 'development',
  });
  const forwarded = new Headers(request.headers);
  forwarded.set('content-security-policy', headers['content-security-policy'] ?? '');
  const response = NextResponse.next({ request: { headers: forwarded } });
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}

export const config = {
  // FIX-HO-018: `/sw.js` sets its own headers (a worker CSP, `no-store`) in its route handler
  matcher: [{ source: '/((?!health$|sw\\.js$|_next/static|_next/image|favicon\\.ico).*)' }],
};
