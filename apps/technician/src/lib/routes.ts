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

/** The diagnostic brief of an assigned request (FIX-TECH-006): the id is encoded into one path segment. */
export const briefPath = (requestId: string): string =>
  `/jobs/${encodeURIComponent(requestId)}/brief`;
