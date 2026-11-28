import { defineSection, field } from '@fixora/platform-config';

/**
 * The server-only configuration of the operations backend-for-frontend (FIX-SEC-005 D7, M10). Never
 * sent to the browser. With `PUBLIC_AUTH_PROVIDER=stytch` the server also needs the three Stytch keys
 * of `@fixora/platform-auth-stytch`'s `stytch` section (two of them sealed by the owner: plan
 * section 7). No value here is a founder, legal or commercial threshold.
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
        "Development and the browser suite only: a loopback http origin that replaces the identity provider's API host; refused unless APP_ENV is development. Never set on a deployed service",
      owner: 'FIX-SEC-005',
    })
    .optional(),
});
