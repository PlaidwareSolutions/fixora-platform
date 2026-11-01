/**
 * `GET /health` (FIX-OBS-001, decision D7; Deployment Manifest section 6): the process serves
 * requests. The client holds no dependency of its own, so there is nothing more to check; it
 * discloses nothing. Rendered on each request and never cached.
 */
export const dynamic = 'force-dynamic';

export function GET(): Response {
  return Response.json({ status: 'ok' }, { headers: { 'cache-control': 'no-store' } });
}
