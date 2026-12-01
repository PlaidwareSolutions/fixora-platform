import type { RouteAccess } from './router.js';

/**
 * The staff-route declaration (FIX-SEC-004 Part 1; ADR-0014 decision 3 and its amendment of
 * 2026-11-07; founder decisions OD-OPSW-001-03 and -04). A staff route is a route under
 * `/api/v1/manage` or a route whose permission only staff roles hold (plan D1); every one declares
 * two distinct factor kinds and the staff session age (8 hours, OD-HO-001-04 item 7), and the staff
 * power actions of OD-HO-001-04 item 6 also a sign-in within 15 minutes. The pipeline enforces all
 * three before authorisation. `apps/api/src/staff-routes.test.ts` fails when a staff route does not
 * declare them, so a later route cannot forget.
 */
export const STAFF_SESSION_RULES = Object.freeze({
  requiredFactors: 'multi',
  sessionAge: 'staff',
} as const);

export interface StaffAccessOptions {
  /**
   * A staff power action: needs a sign-in within `RECENT_AUTHENTICATION_WINDOW_MS`. The list is the
   * founder's (ADR-0014 decision 2) and is pinned in `apps/api/src/staff-routes.test.ts`
   * (`POWER_ACTIONS`): OD-HO-001-04 item 6 (assigning roles, reinstating users, approving or
   * activating policies, placing or releasing legal holds, account closure); founder round 8 added
   * revoking a role, suspending a user and retiring a policy version; FIX-RISK-012 the eligibility
   * block override; FIX-SUP-006 creating a trade, creating a skill and revising a reviewed
   * technician's skills (OD-SUP-006-01, awaiting the founder's ratification); G-PLAT-EVT-REDELIVER-1
   * requesting an event redelivery (plan D-1, OD-W8-24 A).
   */
  readonly powerAction?: boolean;
}

/** `access` with the staff rules added; nothing the caller declared is dropped. */
export function staffAccess(access: RouteAccess, options: StaffAccessOptions = {}): RouteAccess {
  return Object.freeze({
    ...access,
    ...STAFF_SESSION_RULES,
    ...(options.powerAction === true ? { recentAuthentication: true } : {}),
  });
}
