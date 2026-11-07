import { definePublicSection, field } from '@fixora/platform-config/public';

/**
 * The operations app's public configuration (FIX-OPSW-001 D9): `PUBLIC_*` keys only, read by the
 * server at request time and passed to the browser as props; never a `NEXT_PUBLIC_*` substitution.
 *
 * All three keys are optional here. They are not yet set on any Railway service (owner hand-off H-3
 * of the plan), and the Railway rules require every key listed in `.env.example` to be in the
 * manifest, so the keys are documented there in comments. Absent means "sign-in is not available".
 */
export const operationsPublicSection = definePublicSection('operations', {
  PUBLIC_API_BASE_URL: field
    .string({
      description: 'The API origin the browser calls (https; http only on loopback in development)',
      owner: 'FIX-OPSW-001',
    })
    .optional(),
  PUBLIC_AUTH_PROVIDER: field
    .enum(['none', 'fixture', 'stytch'] as const, {
      description:
        'The sign-in adapter: none (sign-in not available), fixture (development and tests only) or the identity provider',
      owner: 'FIX-OPSW-001',
    })
    .optional(),
  PUBLIC_EVIDENCE_ORIGIN: field
    .string({
      description:
        'The origin of the signed evidence links (the storage host), for img-src and media-src; absent means evidence media is not shown in the browser (FIX-OPSW-005 H-11)',
      owner: 'FIX-OPSW-005',
    })
    .optional(),
  PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN: field
    .string({
      description:
        "The identity provider's public token (browser-safe, not a secret); required for the provider",
      owner: 'FIX-OPSW-001',
    })
    .optional(),
});
