import { defineSection, field } from '@fixora/platform-config';

/**
 * The server-only configuration of the operations backend-for-frontend (FIX-SEC-005 D7, M10). Never
 * sent to the browser. With the identity provider selected the server also needs the three keys of
 * the provider adapter's configuration section (two of them sealed by the owner: plan section 7). No value here is a founder, legal or commercial threshold.
 */
export const staffSessionSection = defineSection('staff_session', {
  STAFF_APP_ORIGIN: field
    .string({
      description:
        'The exact public origin of this application (https; http only on loopback in development), for the CSRF origin check and the API base the browser calls',
      owner: 'FIX-SEC-005',
    })
    .optional(),
  STAFF_PROVIDER_API_ORIGIN: field
    .string({
      description:
        "A local machine and the browser suite only: a loopback http origin that replaces the identity provider's API host; refused unless APP_ENV is development and the process is not on the hosting platform (no RAILWAY_ variable). Never set on a deployed service, Development included",
      owner: 'FIX-SEC-005',
    })
    .optional(),
});

/**
 * The hosting platform's own runtime marker (FIX-SEC-005 review MINOR-1). Railway sets variables
 * named `RAILWAY_*` in every deployed service's environment (the manifests already rely on one,
 * `RAILWAY_GIT_COMMIT_SHA`, in every start command). The Development environment's deployed services
 * run with `APP_ENV=development`, so `APP_ENV` alone cannot tell a deployed process from a local one:
 * any non-empty `RAILWAY_*` variable marks the process as deployed. What it covers: every service on
 * the hosting platform the manifests describe. What it does not: a process on any other host with
 * `APP_ENV=development` and no `RAILWAY_*` variable is taken for a local one, so this check fails
 * OPEN there (re-review F2). The backstop is the adapter, which accepts the override only as `http`
 * on a loopback address, so the project secret can still only reach the vendor's hosts or the same
 * machine. A `RAILWAY_*` variable set by mistake on a local machine only refuses the key.
 */
export const HOSTING_PLATFORM_MARKER_PREFIX = 'RAILWAY_';

export function runsOnHostingPlatform(source: Record<string, string | undefined>): boolean {
  return Object.entries(source).some(
    ([key, value]) =>
      key.startsWith(HOSTING_PLATFORM_MARKER_PREFIX) && value !== undefined && value !== '',
  );
}
