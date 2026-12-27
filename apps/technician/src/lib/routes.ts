/** The technician routes (FIX-TECH-001 D3). */
export const ROUTES = Object.freeze({
  entry: '/',
  signIn: '/sign-in',
  /** The technician context: who I am as a technician, my company and my status, from the server. */
  home: '/home',
  /** The job-offer inbox (FIX-TECH-002). */
  offers: '/offers',
  /** My jobs: every live assignment, offer-born and staff-assigned (FIX-TECH-020). */
  jobs: '/jobs',
  /** The schedule: upcoming appointments (FIX-TECH-004). */
  schedule: '/schedule',
  /** The same visits on a week calendar, each with a copy for the phone's calendar. */
  calendar: '/calendar',
  /** The technician's own availability (FIX-TECH-004, OD-W4-11). */
  availability: '/availability',
  /** The technician's own credential status and eligibility (FIX-TECH-014). */
  credentials: '/credentials',
  /** The payout status of the technician's own completed jobs (FIX-TECH-013). */
  earnings: '/earnings',
  /** The Sync Center: what this device has not had confirmed by Fixora (FIX-TECH-017). */
  sync: '/sync',
  /** The person's own notices from Fixora. */
  notifications: '/notifications',
  /** What this app does, in three short pages; opened from a link, never by itself. */
  welcome: '/welcome',
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The diagnostic brief of an assigned request (FIX-TECH-006). The id comes from a server response
 * and is UUID-validated here: anything else (empty, "..", a lone surrogate, markup) yields undefined,
 * so no link is drawn. It never throws and never emits a non-UUID path segment.
 */
export const briefPath = (requestId: string): string | undefined =>
  UUID.test(requestId) ? `/jobs/${requestId}/brief` : undefined;

/**
 * "Set the visit time" of a job (FIX-TECH-020 D-1). The id comes from a server response and is
 * UUID-validated as `briefPath` does: anything else yields undefined, so no link is drawn.
 */
export const visitTimePath = (requestId: string): string | undefined =>
  UUID.test(requestId) ? `/jobs/${requestId}/visit-time` : undefined;

/**
 * "Findings" of a job (FIX-TECH-007 D-1). The id comes from a server response or the route and is
 * UUID-validated as `briefPath` does: anything else yields undefined, so no link is drawn.
 */
export const findingsPath = (requestId: string): string | undefined =>
  UUID.test(requestId) ? `/jobs/${requestId}/findings` : undefined;

/**
 * "Scope" of a job (FIX-TECH-008 D-1). The id comes from the route and is UUID-validated as
 * `briefPath` does: anything else yields undefined, so no link is drawn.
 */
export const scopePath = (requestId: string): string | undefined =>
  UUID.test(requestId) ? `/jobs/${requestId}/scope` : undefined;

/**
 * "Changes to the scope" of a job (FIX-TECH-009 D-1). The id comes from the route and is
 * UUID-validated as `briefPath` does: anything else yields undefined, so no link is drawn.
 */
export const scopeChangePath = (requestId: string): string | undefined =>
  UUID.test(requestId) ? `/jobs/${requestId}/scope-change` : undefined;

/**
 * "Parts used on this job" (FIX-TECH-011 D-1). The id comes from the route and is UUID-validated as
 * `briefPath` does: anything else yields undefined, so no link is drawn.
 */
export const partsPath = (requestId: string): string | undefined =>
  UUID.test(requestId) ? `/jobs/${requestId}/parts` : undefined;

/**
 * "Tasks done on this job" (FIX-TECH-022 D-1). The id comes from the route and is UUID-validated as
 * `briefPath` does: anything else yields undefined, so no link is drawn.
 */
export const tasksPath = (requestId: string): string | undefined =>
  UUID.test(requestId) ? `/jobs/${requestId}/tasks` : undefined;

/**
 * "Photos of this job" (FIX-TECH-010 D-1). The id comes from the route and is UUID-validated as
 * `briefPath` does: anything else yields undefined, so no link is drawn.
 */
export const evidencePath = (requestId: string): string | undefined =>
  UUID.test(requestId) ? `/jobs/${requestId}/evidence` : undefined;

/**
 * "Complete the work" of a job (FIX-TECH-012 D-1). The id comes from the route and is UUID-validated
 * as `briefPath` does: anything else yields undefined, so no link is drawn.
 */
export const completePath = (requestId: string): string | undefined =>
  UUID.test(requestId) ? `/jobs/${requestId}/complete` : undefined;

/**
 * An appointment's detail (FIX-TECH-004), linked from the Sync Center (FIX-TECH-017). The id comes
 * from this device's store and is UUID-validated as `briefPath` does: anything else yields undefined.
 */
export const appointmentPath = (appointmentId: string): string | undefined =>
  UUID.test(appointmentId) ? `${ROUTES.schedule}/${appointmentId}` : undefined;

/**
 * A job offer's detail (FIX-TECH-003), linked from the Sync Center (FIX-TECH-017). The id comes from
 * this device's store and is UUID-validated as `briefPath` does: anything else yields undefined.
 */
export const offerPath = (offerId: string): string | undefined =>
  UUID.test(offerId) ? `${ROUTES.offers}/${offerId}` : undefined;
