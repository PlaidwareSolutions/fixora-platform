import { definePublicSection, field } from '@fixora/platform-config/public';

/**
 * The homeowner app's public configuration (FIX-HO-001 D7): `PUBLIC_*` keys only, read by the
 * server at request time and passed to the browser as props; never a `NEXT_PUBLIC_*` substitution.
 */
export const homeownerPublicSection = definePublicSection('homeowner', {
  PUBLIC_API_BASE_URL: field.string({
    description: 'The API origin the browser calls (https; http only on loopback in development)',
    owner: 'FIX-HO-001',
  }),
  PUBLIC_AUTH_PROVIDER: field.enum(['none', 'fixture', 'stytch'] as const, {
    description:
      'The sign-in adapter: none (sign-in not available yet), fixture (development and tests only) or the identity provider',
    owner: 'FIX-HO-001',
  }),
  PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN: field
    .string({
      description:
        "The identity provider's public token (browser-safe, not a secret); required for the provider",
      owner: 'FIX-HO-001',
    })
    .optional(),
  PUBLIC_STORAGE_ORIGIN: field
    .string({
      description:
        'The origin media uploads go to (https; http only on loopback in development); the only origin the page adds to its connect-src beyond the API and the provider. Unset: uploads are blocked by the CSP.',
      owner: 'FIX-HO-005',
    })
    .optional(),
  PUBLIC_LABEL_PHOTO: field
    .enum(['off', 'on'] as const, {
      description:
        'Whether the equipment pages offer to read a label from a photo. On only where the API reads labels; refused in production. Off: the numbers are typed.',
      owner: 'FIX-HO-023',
    })
    .withDefault('off'),
});
