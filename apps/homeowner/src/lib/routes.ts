/**
 * The homeowner routes (FIX-HO-001 D9). Shared file: FIX-HO-002 and FIX-HO-003 append their entries
 * (plan D19) and never change one.
 */
export const ROUTES = Object.freeze({
  entry: '/',
  signIn: '/sign-in',
  authCallback: '/auth/callback',
  onboardingTerms: '/onboarding/terms',
  onboardingHousehold: '/onboarding/household',
  home: '/home',
  household: (householdId: string) => `/households/${encodeURIComponent(householdId)}`,
  accountPending: '/account/pending',
  accountRestricted: '/account/restricted',
  support: '/support',
  /** FIX-HO-002's entry ("add your home"); a not-found page until it lands. */
  propertyOnboarding: '/property/onboard',
});
