import { createStytchServerSignInProvider } from '@fixora/platform-auth-stytch';
import {
  type StaffSessionLayer,
  createStaffSessionLayer,
} from '@fixora/platform-auth/staff-session';

import { loadServerSettings } from '../server-settings';
import { FORWARDED_OPERATIONS } from './forwarded-operations';

/**
 * The server composition of the operations backend-for-frontend (FIX-SEC-005 D2): the one server
 * module of this app that names the identity vendor. It composes the vendor's server adapter with
 * the vendor-neutral layer of `@fixora/platform-auth/staff-session`. Server-only: the route handlers
 * under `app/session` and `app/api/v1` import it; no browser module may.
 */

/** This application's session cookie (D5); the management app has its own. */
export const OPERATIONS_SESSION_COOKIE = '__Host-fixora-ops';

/** The layer for a configuration, or `undefined` when the identity provider is not configured. */
export function createOperationsStaffSessionLayer(
  source: Record<string, string | undefined> = process.env,
  fetchImpl?: typeof fetch,
): StaffSessionLayer | undefined {
  const { staffSession } = loadServerSettings(source);
  if (staffSession === undefined) return undefined;
  const provider = createStytchServerSignInProvider({
    config: staffSession.stytch,
    appEnv: staffSession.appEnv,
    ...(staffSession.providerApiOrigin === undefined
      ? {}
      : { apiOrigin: staffSession.providerApiOrigin }),
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
  });
  return createStaffSessionLayer({
    provider,
    origin: staffSession.origin,
    cookieName: OPERATIONS_SESSION_COOKIE,
    apiOrigin: staffSession.apiOrigin,
    operations: FORWARDED_OPERATIONS,
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
  });
}

/**
 * Every route bundle of this process shares one layer and so one session store (M7): it is kept on
 * `globalThis`, built on first use from the process environment.
 */
const HELD = Symbol.for('fixora.operations-web.staff-session');
interface Held {
  readonly layer: StaffSessionLayer | undefined;
}

export function staffSessionLayer(): StaffSessionLayer | undefined {
  const holder = globalThis as unknown as Record<symbol, Held | undefined>;
  const held = holder[HELD] ?? { layer: createOperationsStaffSessionLayer() };
  holder[HELD] = held;
  return held.layer;
}

/** The answer of a session or forwarder route when the layer is absent or misconfigured. */
export function layerUnavailable(misconfigured: boolean): Response {
  return Response.json(misconfigured ? { status: 'misconfigured' } : { status: 'not_available' }, {
    status: misconfigured ? 503 : 404,
    headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}

/** Runs a layer step, answering for an absent or misconfigured layer without any detail. */
export async function withLayer(
  step: (layer: StaffSessionLayer) => Promise<Response>,
): Promise<Response> {
  let layer: StaffSessionLayer | undefined;
  try {
    layer = staffSessionLayer();
  } catch {
    return layerUnavailable(true);
  }
  return layer === undefined ? layerUnavailable(false) : step(layer);
}
