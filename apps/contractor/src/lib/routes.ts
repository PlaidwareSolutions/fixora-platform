/** The contractor routes (FIX-CON-001 D-8, D-9). Later requirements append their rows here. */
export const ROUTES = Object.freeze({
  entry: '/',
  signIn: '/sign-in',
  dashboard: '/dashboard',
  technicians: '/technicians',
  availability: '/availability',
  technicianInvite: '/technicians/invite',
  members: '/technicians/members',
  profile: '/profile',
  serviceZones: '/service-zones',
  team: '/team',
  credentials: '/credentials',
  insurance: '/insurance',
  // FIX-CON-009 Part 2: the company's job report (the specification's illustrative `/contractor/jobs`)
  jobs: '/jobs',
  // FIX-CON-010: the company's payout report (the specification's illustrative `/contractor/payouts`)
  payouts: '/payouts',
  // FIX-CON-013 Part 3: the administrator's own notices
  notifications: '/notifications',
  support: '/support',
});
