import { type ClientReporter, FIRST_TASK_EVENTS } from '../reporting';
import { ROUTES } from '../routes';

/**
 * The critical workflows (FIX-HO-018 D6): the pages where a reload would lose work the person has
 * not sent, or interrupt a ceremony. On these pages no update or install offer is shown, an update
 * is never applied, and a reload the person already asked for waits until they leave.
 *
 * Built from the route table (review m7), so a renamed route cannot silently drop out. Every page
 * under `src/app` must be classified either here or in `NON_CRITICAL_PAGES` with a reason;
 * `critical.test.ts` walks `src/app` and fails on a page in neither list, so a new page forces a
 * decision. Scope approval (FIX-HO-012, `/service/[requestId]/scope-change`) is here; so is the
 * completion page since it carries the sign-off and the typed statement of a problem (FIX-HO-014
 * H-6, H-8); so is the payment page (FIX-HO-013 D-1: an authorization being sent).
 */

/** A placeholder for a dynamic segment (`/households/[householdId]`). */
const SEGMENT = '__segment__';

/** The path of a route (the route functions may add a query; only the path is matched). */
function pathOf(route: string): string {
  return route.split('?')[0] ?? route;
}

export const CRITICAL_PAGES: Readonly<Record<string, string>> = Object.freeze({
  // FIX-HO-005: capture and upload (media is in memory until uploaded)
  [pathOf(ROUTES.diagnoseCapture(SEGMENT))]: 'capture and upload',
  // FIX-HO-004: the guided questions (unsaved answers are in memory)
  [ROUTES.diagnoseIntake]: 'unsaved answers',
  // FIX-HO-008: availability windows being chosen
  [pathOf(ROUTES.diagnoseBook(SEGMENT))]: 'availability being chosen',
  // FIX-HO-002: the address and the equipment step
  [ROUTES.propertyOnboarding]: 'typed address',
  [pathOf(ROUTES.propertyOnboardEquipment(SEGMENT))]: 'typed equipment',
  [pathOf(ROUTES.propertyAddress(SEGMENT))]: 'typed address',
  [pathOf(ROUTES.propertyEquipmentEdit(SEGMENT, SEGMENT))]: 'typed model and serial number',
  // FIX-HO-001 and FIX-HO-021: sign-in (code and passkey ceremonies), the sign-in return, account forms
  [ROUTES.signIn]: 'code entry and passkey ceremony',
  [ROUTES.authCallback]: 'sign-in return',
  [ROUTES.signUp]: 'typed account details',
  [ROUTES.forgotPassword]: 'typed address',
  [ROUTES.resetPassword]: 'one-time token and new password',
  [ROUTES.accountPending]: 'verification code entry',
  [ROUTES.accountPasskeys]: 'passkey ceremony',
  [ROUTES.onboardingTerms]: 'terms step in progress',
  [ROUTES.onboardingHousehold]: 'typed household name',
  [ROUTES.household(SEGMENT)]: 'household forms',
  // FIX-ID-006: consents and the deletion request
  [ROUTES.accountPrivacy]: 'consents and deletion request',
  // FIX-HO-012: the decision on a scope change (an answer being sent is held in memory)
  [ROUTES.serviceScopeChange(SEGMENT)]: 'scope change decision being sent',
  // FIX-HO-014 H-6, H-8: the sign-off being confirmed and a typed statement of a problem (in memory)
  [ROUTES.serviceComplete(SEGMENT)]: 'sign-off and typed problem statement being sent',
  // FIX-HO-013 D-1: the card entry and the authorization being sent (held in memory)
  [ROUTES.servicePayment(SEGMENT)]: 'payment authorization being sent',
});

/** Every other page, each with the reason it may show an offer (nothing typed is held in memory). */
export const NON_CRITICAL_PAGES: Readonly<Record<string, string>> = Object.freeze({
  [ROUTES.entry]: 'entry screen, no form',
  [ROUTES.home]: 'read only',
  [ROUTES.services]: 'read only',
  [ROUTES.calendar]: 'read only',
  [ROUTES.welcome]: 'words to read, nothing typed',
  [ROUTES.support]: 'read only',
  [ROUTES.account]: 'links and single-tap choices, nothing typed',
  [ROUTES.accountRestricted]: 'read only',
  [ROUTES.waitlist]: 'single-tap actions, nothing typed',
  [ROUTES.property]: 'read only',
  [pathOf(ROUTES.propertyEquipmentList(SEGMENT))]: 'read only',
  // FIX-HO-016 D-16: the item's warranty entries are added and corrected from an in-place confirm
  [pathOf(ROUTES.propertyEquipmentItem(SEGMENT, SEGMENT))]:
    'typed entries are sent from an in-place confirm; an update reload happens only when the person asks',
  [pathOf(ROUTES.propertyOnboardDone(SEGMENT))]: 'confirmation, the task is done',
  [ROUTES.diagnose]: 'chooser, nothing typed',
  [pathOf(ROUTES.diagnoseStatus(SEGMENT))]: 'read only',
  [pathOf(ROUTES.diagnoseResult(SEGMENT))]: 'read only',
  [pathOf(ROUTES.diagnoseRequest(SEGMENT))]: 'read only, single-tap actions',
  // FIX-HO-011: the scope of work is a read; FIX-HO-012's decision has its own critical route
  [ROUTES.serviceScope(SEGMENT)]: 'read only',
  // FIX-HO-017: the inbox; marking a notice read is a single tap, nothing typed
  [ROUTES.notifications]: 'single-tap actions, nothing typed',
  // FIX-HO-017 Part 2: the preference choices; each change is a tap and an in-place confirm
  [ROUTES.accountPreferences]: 'single-tap actions with an in-place confirm, nothing typed',
  // FIX-HO-016 D-16 (the lead's brief): the maintenance and warranty records of a home
  [ROUTES.maintenance]:
    'typed entries are sent from an in-place confirm; an update reload happens only when the person asks',
  // FIX-HO-015 D-18: the service history of a home is a read
  [ROUTES.history]: 'read only',
});

function matcher(pattern: string): RegExp {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll(SEGMENT, '[^/]+');
  return new RegExp(`^${escaped}/?$`);
}

const CRITICAL_MATCHERS = Object.keys(CRITICAL_PAGES).map(matcher);

export function isCriticalPath(pathname: string): boolean {
  return CRITICAL_MATCHERS.some((pattern) => pattern.test(pathname));
}

/** A route pattern in the form the test compares with `src/app` (`[name]` and the placeholder become `*`). */
export function normalisePattern(pattern: string): string {
  return pattern.replaceAll(SEGMENT, '*').replace(/\[[^\]]+\]/g, '*');
}

const FIRST_TASKS: ReadonlySet<string> = new Set(Object.values(FIRST_TASK_EVENTS));

/** The reporter, with the three server-confirmed first tasks also telling the install offer (D8). */
export function observeFirstTask(
  reporter: ClientReporter,
  onFirstTask: () => void,
): ClientReporter {
  return Object.freeze({
    report(fields: Readonly<Record<string, unknown>>) {
      reporter.report(fields);
      if (
        fields.kind === 'funnel' &&
        typeof fields.name === 'string' &&
        FIRST_TASKS.has(fields.name)
      ) {
        try {
          onFirstTask();
        } catch {
          // the offer is a convenience; the report already went out
        }
      }
    },
  });
}
