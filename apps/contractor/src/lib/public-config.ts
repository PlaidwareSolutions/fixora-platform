import { definePublicSection, field } from '@fixora/platform-config/public';

/**
 * The contractor app's public configuration (FIX-CON-001 D-1): `PUBLIC_*` keys only, read by the
 * server at request time and passed to the browser as props; never a `NEXT_PUBLIC_*` substitution.
 */
export const contractorPublicSection = definePublicSection('contractor', {
  PUBLIC_API_BASE_URL: field.string({
    description: 'The API origin the browser calls (https; http only on loopback in development)',
    owner: 'FIX-CON-001',
  }),
  PUBLIC_AUTH_PROVIDER: field.enum(['none', 'fixture', 'stytch'] as const, {
    description:
      'The sign-in adapter: none (sign-in not available yet), fixture (development and tests only) or the identity provider',
    owner: 'FIX-CON-001',
  }),
  PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN: field
    .string({
      description:
        "The identity provider's public token (browser-safe, not a secret); required for the provider",
      owner: 'FIX-CON-001',
    })
    .optional(),
  PUBLIC_SESSION_MINUTES: field
    .integer({
      min: 1,
      description:
        'The session length asked of the identity provider, in minutes. Undecided for a contractor administrator (OD-CON-001-01): unset means the provider is not offered.',
      owner: 'FIX-CON-001',
    })
    .optional(),
  PUBLIC_STORAGE_ORIGIN: field
    .string({
      description:
        'The origin credential documents are uploaded to (https; http only on loopback in development); the only origin the page adds to its connect-src beyond the API and the provider. Unset: the document upload is not offered.',
      owner: 'FIX-CON-005',
    })
    .optional(),
  PUBLIC_TECHNICIAN_APP_ORIGIN: field
    .string({
      description:
        'The technician app origin an organization invitation link is handed to (Invitation acceptance D7). Optional; unset means the contractor app only says to open the link in the technician app. https, or http on loopback in development.',
      owner: 'Invitation acceptance',
    })
    .optional(),
});
