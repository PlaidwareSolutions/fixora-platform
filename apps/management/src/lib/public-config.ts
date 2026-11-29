import { definePublicSection, field } from '@fixora/platform-config/public';

/**
 * The management app's public configuration (FIX-MGMT-001 D12, the FIX-OPSW-001 D9 form): `PUBLIC_*` keys only, read by the
 * server at request time and passed to the browser as props; never a `NEXT_PUBLIC_*` substitution.
 *
 * All three keys are optional here. They are not yet set on any Railway service (owner actions of
 * OD-W8-13), and the Railway rules require every key listed in `.env.example` to be in the
 * manifest, so the keys are documented there in comments. Absent means "sign-in is not available".
 */
export const managementPublicSection = definePublicSection('management', {
  PUBLIC_API_BASE_URL: field
    .string({
      description: 'The API origin the browser calls (https; http only on loopback in development)',
      owner: 'FIX-MGMT-001',
    })
    .optional(),
  PUBLIC_AUTH_PROVIDER: field
    .enum(['none', 'fixture', 'stytch'] as const, {
      description:
        'The sign-in adapter: none (sign-in not available), fixture (development and tests only) or the identity provider',
      owner: 'FIX-MGMT-001',
    })
    .optional(),
  PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN: field
    .string({
      description:
        "The identity provider's public token (browser-safe, not a secret); required for the provider",
      owner: 'FIX-MGMT-001',
    })
    .optional(),
});
