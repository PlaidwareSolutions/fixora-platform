/** The technician routes (FIX-TECH-001 D3). */
export const ROUTES = Object.freeze({
  entry: '/',
  signIn: '/sign-in',
  /** The technician context: who I am as a technician, my company and my status, from the server. */
  home: '/home',
  /** The job-offer inbox (FIX-TECH-002). */
  offers: '/offers',
  /** The schedule: upcoming appointments (FIX-TECH-004). */
  schedule: '/schedule',
  /** The technician's own availability (FIX-TECH-004, OD-W4-11). */
  availability: '/availability',
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The diagnostic brief of an assigned request (FIX-TECH-006). The id comes from a server response
 * and is UUID-validated here: anything else (empty, "..", a lone surrogate, markup) yields undefined,
 * so no link is drawn. It never throws and never emits a non-UUID path segment.
 */
export const briefPath = (requestId: string): string | undefined =>
  UUID.test(requestId) ? `/jobs/${requestId}/brief` : undefined;
