/**
 * FIX-HO-020 D-4 (precedent FIX-TECH-019 D-4): the route a report names is the TEMPLATE of its page
 * (`/service/[requestId]/scope-change`), never the address bar. Several homeowner pages hold an
 * identifier in their path (a household, an equipment item, a service request), which OD-W7-21
 * option A does not allow in an event and FIX-OBS-002 D3 keeps out of labels. The reporter applies
 * this to every report, so no call site can send an id in a route, whatever it passes.
 *
 * One entry per `page.tsx` under `src/app`; `route-template.test.ts` walks the directory and fails
 * when a page is missing here or an entry has no page.
 */
export const ROUTE_TEMPLATES = Object.freeze([
  '/',
  '/account',
  '/account/passkeys',
  '/account/pending',
  '/account/preferences',
  '/account/privacy',
  '/account/restricted',
  '/auth/callback',
  '/calendar',
  '/diagnose',
  '/diagnose/book',
  '/diagnose/capture',
  '/diagnose/intake',
  '/diagnose/request',
  '/diagnose/result',
  '/diagnose/status',
  '/forgot-password',
  '/history',
  '/home',
  '/households/[householdId]',
  '/maintenance',
  '/notifications',
  '/onboarding/household',
  '/onboarding/terms',
  '/property',
  '/property/address',
  '/property/equipment',
  '/property/equipment/[equipmentId]',
  '/property/equipment/[equipmentId]/edit',
  '/property/onboard',
  '/property/onboard/done',
  '/property/onboard/equipment',
  '/reset-password',
  '/service/[requestId]/complete',
  '/service/[requestId]/payment',
  '/service/[requestId]/scope',
  '/service/[requestId]/scope-change',
  '/services',
  '/sign-in',
  '/sign-up',
  '/support',
  '/waitlist',
  '/welcome',
] as const);

/** The route of a path that matches no page (FIX-OBS-002's label for an unknown route). */
export const UNMATCHED_ROUTE = 'unmatched';

const TEMPLATES = new Set<string>(ROUTE_TEMPLATES);

const MATCHERS: readonly (readonly [RegExp, string])[] = ROUTE_TEMPLATES.map((template) => {
  const pattern = template
    .split('/')
    .map((segment) => (/^\[[A-Za-z]+\]$/.test(segment) ? '[^/]+' : segment.replace(/-/g, '\\-')))
    .join('/');
  return [new RegExp(`^${pattern === '' ? '/' : pattern}/?$`), template] as const;
});

/** A path the reporter may look at: starts with `/`, no query, no fragment, no space, bounded. */
const PATH_SHAPED = /^\/[A-Za-z0-9._~%/-]{0,300}$/;

/**
 * The template of a path, `unmatched` for a path of no page, or undefined when the value is not a
 * path at all (the report is then dropped).
 */
export function routeTemplate(value: string): string | undefined {
  if (TEMPLATES.has(value)) return value;
  if (!PATH_SHAPED.test(value)) return undefined;
  for (const [pattern, template] of MATCHERS) if (pattern.test(value)) return template;
  return UNMATCHED_ROUTE;
}

/** The route of the page now, as a template (the reporter would template it anyway). */
export function currentRoute(): string {
  if (typeof window === 'undefined') return '/';
  return routeTemplate(window.location.pathname) ?? UNMATCHED_ROUTE;
}
