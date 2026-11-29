import { withLayer } from '../../../../lib/server/staff-session';

/**
 * `/api/v1/*` on this application's origin (FIX-SEC-005 D8): the forwarder of the backend-for-
 * frontend. Only the operations of `lib/server/forwarded-operations.ts` reach `fixora-api`, server to
 * server with the bearer the server holds; nothing is cached or logged.
 */
export const dynamic = 'force-dynamic';

function handle(request: Request): Promise<Response> {
  return withLayer((layer) => layer.forward(request));
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
