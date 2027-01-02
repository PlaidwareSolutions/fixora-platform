import { type ROUTE_TEMPLATES, routeTemplate } from './telemetry/route-template';

/**
 * The browser's title of each page (WCAG 2.4.2), "Your calendar - Fixora", so that tabs, the history
 * and a screen reader after a page change tell the pages apart. A title is kept in the browser's
 * history: it names the page only, never a person, a home or a request. The table is total over the
 * pages (`ROUTE_TEMPLATES`, which a test compares with `src/app`).
 */
const TITLES: Readonly<Record<(typeof ROUTE_TEMPLATES)[number], string | undefined>> =
  Object.freeze({
    '/': undefined,
    '/account': 'Account',
    '/account/passkeys': 'Your passkeys',
    '/account/pending': 'Your account is almost ready',
    '/account/preferences': 'Notification preferences',
    '/account/privacy': 'Privacy',
    '/account/restricted': 'Your account is restricted',
    '/auth/callback': 'Sign in',
    '/calendar': 'Your calendar',
    '/diagnose': 'Start a diagnosis',
    '/diagnose/book': 'Request a technician',
    '/diagnose/capture': 'Add photos or video',
    '/diagnose/intake': 'Answer a few questions',
    '/diagnose/request': 'Your request',
    '/diagnose/result': 'Your result',
    '/diagnose/status': 'Progress',
    '/forgot-password': 'Reset your password',
    '/history': 'Service history',
    '/home': 'Home',
    '/households/[householdId]': 'Your household',
    '/maintenance': 'Maintenance and warranty records',
    '/notifications': 'Notifications',
    '/onboarding/household': 'Create your household',
    '/onboarding/terms': 'Terms of service',
    '/property': 'Your home',
    '/property/address': 'Change the address',
    '/property/equipment': 'Equipment',
    '/property/equipment/[equipmentId]': 'Equipment details',
    '/property/equipment/[equipmentId]/edit': 'Correct the equipment details',
    '/property/onboard': 'Add your home',
    '/property/onboard/done': 'Your home is added',
    '/property/onboard/equipment': 'Add equipment',
    '/reset-password': 'Choose a new password',
    '/service/[requestId]/complete': 'Completed work',
    '/service/[requestId]/payment': 'Payment',
    '/service/[requestId]/scope': 'The work',
    '/service/[requestId]/scope-change': 'Change to the scope of work',
    '/services': 'Open services',
    '/sign-in': 'Sign in',
    '/sign-up': 'Create an account',
    '/support': 'Support',
    '/waitlist': 'Your waitlist',
    '/welcome': 'How Fixora works',
  });

const BRAND = 'Fixora';

const isPage = (route: string | undefined): route is keyof typeof TITLES =>
  route !== undefined && Object.hasOwn(TITLES, route);

/** The title of the page at this path; an address no page has says so. */
export function pageTitle(path: string): string {
  const route = routeTemplate(path);
  const name = isPage(route) ? TITLES[route] : 'Page not found';
  return name === undefined ? BRAND : `${name} - ${BRAND}`;
}
