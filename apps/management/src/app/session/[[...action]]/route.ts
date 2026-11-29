import { withLayer } from '../../../lib/server/staff-session';

/**
 * `/session` and `/session/*` (FIX-SEC-005): the sign-in routes of the backend-for-frontend. The
 * layer of `@fixora/platform-auth/staff-session` does all the work; nothing is cached or logged.
 */
export const dynamic = 'force-dynamic';

function handle(request: Request): Promise<Response> {
  return withLayer((layer) => layer.session(request));
}

export const GET = handle;
export const POST = handle;
