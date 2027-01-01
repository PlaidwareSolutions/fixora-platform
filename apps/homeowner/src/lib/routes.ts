/**
 * The homeowner routes (FIX-HO-001 D9). Shared kernel file (FIX-HO-002 D14, the K1 pull request):
 * every route constant of FIX-HO-002 and FIX-HO-003 is added here once; neither branch edits it again.
 */
export const ROUTES = Object.freeze({
  entry: '/',
  signIn: '/sign-in',
  authCallback: '/auth/callback',
  /** FIX-HO-021: create an account with a password. */
  signUp: '/sign-up',
  /** FIX-HO-021: ask for a password reset message. */
  forgotPassword: '/forgot-password',
  /** FIX-HO-021: the page the reset message links to; carries a token in its address (read once, removed at once). */
  resetPassword: '/reset-password',
  /** The Account page: homes, household, choices of this person and device, sign out. */
  account: '/account',
  /** FIX-HO-021: list, add and remove passkeys. */
  accountPasskeys: '/account/passkeys',
  /** FIX-ID-006: consents, closing the account and asking for deletion. */
  accountPrivacy: '/account/privacy',
  onboardingTerms: '/onboarding/terms',
  onboardingHousehold: '/onboarding/household',
  home: '/home',
  /** The home page with one of several homes chosen. */
  homeFor: (propertyId: string) => `/home?home=${encodeURIComponent(propertyId)}`,
  /** How Fixora works, in four short steps: offered once on the home page, kept on the Account page. */
  welcome: '/welcome',
  /** The open services of every home. */
  services: '/services',
  /** The visits of every home by day. */
  calendar: '/calendar',
  household: (householdId: string) => `/households/${encodeURIComponent(householdId)}`,
  accountPending: '/account/pending',
  accountRestricted: '/account/restricted',
  support: '/support',
  /** FIX-HO-002's entry ("add your home"). */
  propertyOnboarding: '/property/onboard',
  /** The same page, for a person who wanted to start a diagnosis and has no home yet: it says why. */
  propertyOnboardingFirst: '/property/onboard?for=diagnosis',
  /** FIX-HO-002: the equipment step; works for any property the household can read. */
  propertyOnboardEquipment: (propertyId: string) =>
    `/property/onboard/equipment?property=${encodeURIComponent(propertyId)}`,
  /** FIX-HO-002: the confirmation after the onboarding. */
  propertyOnboardDone: (propertyId: string) =>
    `/property/onboard/done?property=${encodeURIComponent(propertyId)}`,
  /** FIX-HO-002: my waitlist entries, leave and withdraw consent. */
  waitlist: '/waitlist',
  /** FIX-HO-003: the property dashboard (the picker when the household has several homes). */
  property: '/property',
  propertyFor: (propertyId: string) => `/property?property=${encodeURIComponent(propertyId)}`,
  /** Correct the address of a home (the owner's Flutter app; `updatePropertyAddress`). */
  propertyAddress: (propertyId: string) =>
    `/property/address?property=${encodeURIComponent(propertyId)}`,
  /** The equipment step, opened from a home that is already set up: it returns to the list. */
  propertyAddEquipment: (propertyId: string) =>
    `/property/onboard/equipment?property=${encodeURIComponent(propertyId)}&back=list`,
  /** Correct the model and serial number of one item. */
  propertyEquipmentEdit: (propertyId: string, equipmentId: string) =>
    `/property/equipment/${encodeURIComponent(equipmentId)}/edit?property=${encodeURIComponent(propertyId)}`,
  /** FIX-HO-003: the read-only equipment list of one property. */
  propertyEquipmentList: (propertyId: string) =>
    `/property/equipment?property=${encodeURIComponent(propertyId)}`,
  /** FIX-HO-003: one equipment item with its facts. */
  propertyEquipmentItem: (propertyId: string, equipmentId: string) =>
    `/property/equipment/${encodeURIComponent(equipmentId)}?property=${encodeURIComponent(propertyId)}`,
  /** FIX-HO-004: start a diagnosis; `?property=<uuid>` preselects a property. */
  diagnose: '/diagnose',
  diagnoseFor: (propertyId: string) => `/diagnose?property=${encodeURIComponent(propertyId)}`,
  /** FIX-HO-004: the guided questions of one case (`?case=<uuid>`, an identifier only). */
  diagnoseIntake: '/diagnose/intake',
  /** FIX-HO-005 owns this route; FIX-HO-004 lands on an honest placeholder. */
  diagnoseCapture: (caseId: string) => `/diagnose/capture?case=${encodeURIComponent(caseId)}`,
  /** FIX-HO-006 owns this route; FIX-HO-005 links to it after an accepted submit. */
  diagnoseStatus: (caseId: string) => `/diagnose/status?case=${encodeURIComponent(caseId)}`,
  /** FIX-HO-007: the preliminary result of one case, reached from the `READY` step of the status page. */
  diagnoseResult: (caseId: string) => `/diagnose/result?case=${encodeURIComponent(caseId)}`,
  /** FIX-HO-008: choose availability and send a service request, from a result the server offers booking for. */
  diagnoseBook: (caseId: string) => `/diagnose/book?case=${encodeURIComponent(caseId)}`,
  /** FIX-HO-008: where a service request stands, from the server's state. */
  diagnoseRequest: (requestId: string) =>
    `/diagnose/request?request=${encodeURIComponent(requestId)}`,
  /** FIX-HO-011: the technician-confirmed scope and the work status of a request's current work order. */
  serviceScope: (requestId: string) => `/service/${encodeURIComponent(requestId)}/scope`,
  /** FIX-HO-012: the pending scope change of a request's current work order, and the decision on it. */
  serviceScopeChange: (requestId: string) =>
    `/service/${encodeURIComponent(requestId)}/scope-change`,
  /** FIX-HO-014: the technician's record of the completed work of a request's current work order. */
  serviceComplete: (requestId: string) => `/service/${encodeURIComponent(requestId)}/complete`,
  /** FIX-HO-013: the payment of a request's current work order: what is authorized and its status. */
  servicePayment: (requestId: string) => `/service/${encodeURIComponent(requestId)}/payment`,
  /** FIX-HO-017: the caller's in-app notices, with marking read. */
  notifications: '/notifications',
  /** FIX-HO-017 Part 2: the notification choices the server states, each change confirmed in place. */
  accountPreferences: '/account/preferences',
  /** FIX-HO-016: the maintenance and warranty records of a home (the picker when the household has several). */
  maintenance: '/maintenance',
  maintenanceFor: (propertyId: string) => `/maintenance?property=${encodeURIComponent(propertyId)}`,
  /** FIX-HO-015: the completed work of a home the caller booked (the picker when the household has several). */
  history: '/history',
  historyFor: (propertyId: string) => `/history?property=${encodeURIComponent(propertyId)}`,
});

/**
 * Pages whose address may carry another party's words, which must never be kept or sent on (FIX-HO-013
 * D-7, review round 2026-12-01 MAJOR-2): the card provider's return to the payment page (a "succeeded"
 * status, a client secret). Their query is never remembered for after sign-in (`Protected`), and the
 * proxy gives them `Referrer-Policy: no-referrer`, as the reset page's token (FIX-HO-021).
 */
const PAYMENT_PATH = /^\/service\/[^/]+\/payment\/?$/;
const QUERY_NOT_KEPT: readonly RegExp[] = Object.freeze([PAYMENT_PATH]);

/** Whether this path is the payment page (the one page that may load the card provider's fields). */
export function isPaymentPath(path: string): boolean {
  return PAYMENT_PATH.test(path);
}

/** Whether this path's query may be kept (remembered or sent on in a referrer). */
export function keepsQuery(path: string): boolean {
  return !QUERY_NOT_KEPT.some((pattern) => pattern.test(path));
}

/** The address remembered for after sign-in: the path, and its query only where it may be kept. */
export function rememberedAddress(path: string, search: string): string {
  return keepsQuery(path) ? `${path}${search}` : path;
}
