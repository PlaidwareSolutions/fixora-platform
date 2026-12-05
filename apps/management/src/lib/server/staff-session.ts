import {
  createStaffAppLayer,
  heldStaffAppLayer,
  withStaffAppLayer,
} from '@fixora/platform-auth-stytch/staff-app';
import type { StaffSessionLayer } from '@fixora/platform-auth/staff-session';

import { loadServerSettings } from '../server-settings';
import { FORWARDED_OPERATIONS } from './forwarded-operations';

/**
 * The management app's part of the backend-for-frontend (FIX-SEC-005; Part 2 P2-D1): its cookie and
 * its forwarded operations. Everything else, the configuration section, the deployed-service rule,
 * the provider composition and the process-wide holder, is the shared
 * `@fixora/platform-auth-stytch/staff-app` that the operations app uses too. Server-only: the route
 * handlers under `app/session` and `app/api/v1` import it; no browser module may.
 */

/** This application's session cookie (Part 2 P2-D3); the operations app has its own. */
export const MANAGEMENT_SESSION_COOKIE = '__Host-fixora-mgmt';

/** The layer for a configuration, or `undefined` when the identity provider is not configured. */
export function createManagementStaffSessionLayer(
  source: Record<string, string | undefined> = process.env,
  fetchImpl?: typeof fetch,
): StaffSessionLayer | undefined {
  const { staffSession } = loadServerSettings(source);
  if (staffSession === undefined) return undefined;
  return createStaffAppLayer({
    appName: 'management-web',
    settings: staffSession,
    cookieName: MANAGEMENT_SESSION_COOKIE,
    operations: FORWARDED_OPERATIONS,
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
  });
}

export function staffSessionLayer(): StaffSessionLayer | undefined {
  return heldStaffAppLayer('management-web', () => createManagementStaffSessionLayer());
}

/** Runs a layer step, answering for an absent or misconfigured layer without any detail. */
export function withLayer(
  step: (layer: StaffSessionLayer) => Promise<Response>,
): Promise<Response> {
  return withStaffAppLayer(staffSessionLayer, step);
}
