/**
 * FIX-TECH-019 D-4: the route a report names is the TEMPLATE of its page (`/jobs/[requestId]/findings`),
 * never the address bar. A job page's path holds the service request id, an identifier of the
 * homeowner's job that OD-W5-16 option A does not allow in telemetry and FIX-OBS-002 D3 keeps out of
 * labels. The reporter applies this to every report, so no call site can send an id in a route.
 *
 * One entry per `page.tsx` under `src/app`; `route-template.test.ts` walks the directory and fails
 * when a page is missing here or an entry has no page.
 */
export const ROUTE_TEMPLATES = Object.freeze([
  '/',
  '/availability',
  '/calendar',
  '/credentials',
  '/earnings',
  '/home',
  '/jobs',
  '/jobs/[requestId]/brief',
  '/jobs/[requestId]/complete',
  '/jobs/[requestId]/evidence',
  '/jobs/[requestId]/findings',
  '/jobs/[requestId]/parts',
  '/jobs/[requestId]/scope',
  '/jobs/[requestId]/scope-change',
  '/jobs/[requestId]/tasks',
  '/jobs/[requestId]/visit-time',
  '/notifications',
  '/offers',
  '/offers/[offerId]',
  '/organization-invitations/accept',
  '/schedule',
  '/schedule/[appointmentId]',
  '/sign-in',
  '/sync',
  '/welcome',
] as const);

/** The route of a path that matches no page (FIX-OBS-002's label for an unknown route). */
export const UNMATCHED_ROUTE = 'unmatched';

const TEMPLATES = new Set<string>(ROUTE_TEMPLATES);

const MATCHERS: readonly (readonly [RegExp, string])[] = ROUTE_TEMPLATES.map((template) => {
  const pattern = template
    .split('/')
    .map((segment) => (/^\[[A-Za-z]+\]$/.test(segment) ? '[^/]+' : segment.replace(/[-]/g, '\\-')))
    .join('/');
  return [new RegExp(`^${pattern === '' ? '/' : pattern}/?$`), template] as const;
});

/** A path the reporter may look at: starts with `/`, no query, no fragment, no space, bounded. */
const PATH_SHAPED = /^\/[A-Za-z0-9._~%/[\]-]{0,300}$/;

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
