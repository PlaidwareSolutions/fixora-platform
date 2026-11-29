import { APP_ENVIRONMENTS, type AppEnvironment } from '@fixora/platform-config';

/**
 * The adapter key of the scripted fake partner and the partner label of the Staging test receiver
 * (FIX-ECO-006 plan D-3, D-17). Neither may be composed in Production (OD-W10-03 A: "the scripted
 * partner is composed only outside Production").
 */
export const SCRIPTED_PARTNER_ADAPTER_KEY = 'scripted-partner';
export const TEST_RECEIVER_PARTNER = 'fixora-test-receiver';

/** The webhook provider-label grammar (`platform/webhooks`), at most 64 characters. */
const LABEL = /^[a-z0-9][a-z0-9-]{0,63}$/;

const NOT_IN_PRODUCTION: ReadonlySet<string> = new Set([
  SCRIPTED_PARTNER_ADAPTER_KEY,
  TEST_RECEIVER_PARTNER,
]);

/**
 * Refuses, at start, a Production composition that names the scripted partner or the test receiver
 * (D-14). Every composition helper of the deployables calls it with the adapter keys and partner
 * labels it composes; an unknown environment is refused too.
 */
export function assertPartnerComposition(
  environment: AppEnvironment,
  names: readonly string[],
): void {
  if (!APP_ENVIRONMENTS.includes(environment)) {
    throw new TypeError(
      `partner composition: environment must be one of ${APP_ENVIRONMENTS.join(', ')}`,
    );
  }
  // review R-5: only canonical labels, so no spelling ('Scripted-Partner', a trailing space, an
  // underscore) can slip past the Production refusal
  const list: unknown = names;
  if (
    !Array.isArray(list) ||
    !list.every((name: unknown) => typeof name === 'string' && LABEL.test(name))
  ) {
    throw new TypeError(
      'partner composition: every adapter key and partner label is lower-case letters, digits and hyphens (at most 64 characters)',
    );
  }
  if (environment === 'production' && names.some((name) => NOT_IN_PRODUCTION.has(name))) {
    throw new Error(
      `partner composition refused: ${SCRIPTED_PARTNER_ADAPTER_KEY} and ${TEST_RECEIVER_PARTNER} are never composed in production`,
    );
  }
}
