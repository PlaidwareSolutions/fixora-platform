import { definePublicSection, field } from '@fixora/platform-config/public';

/**
 * The technician app's public configuration (FIX-TECH-001 D2; the shape of FIX-HO-001 D7):
 * `PUBLIC_*` keys only, read by the server at request time and passed to the browser as props;
 * never a `NEXT_PUBLIC_*` substitution. No storage origin: this app uploads nothing yet.
 */
export const technicianPublicSection = definePublicSection('technician', {
  PUBLIC_API_BASE_URL: field.string({
    description: 'The API origin the browser calls (https; http only on loopback in development)',
    owner: 'FIX-TECH-001',
  }),
  PUBLIC_AUTH_PROVIDER: field.enum(['none', 'fixture', 'stytch'] as const, {
    description:
      'The sign-in adapter: none (sign-in not available yet), fixture (development and tests only) or the identity provider',
    owner: 'FIX-TECH-001',
  }),
  PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN: field
    .string({
      description:
        "The identity provider's public token (browser-safe, not a secret); required for the provider",
      owner: 'FIX-TECH-001',
    })
    .optional(),
});
