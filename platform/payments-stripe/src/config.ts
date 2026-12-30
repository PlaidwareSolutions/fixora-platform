import {
  type AppEnvironment,
  ConfigError,
  type ConfigFinding,
  type SecretValue,
  type SectionValues,
  defineSection,
  field,
} from '@fixora/platform-config';

import { PAYMENT_ENVIRONMENTS } from './environments.js';
import { UNPROVEN_PAYMENT_CASES, type UnprovenCase } from './unproven-cases.js';

const OWNER = 'FIX-COM-006';
const SECTION = 'payments';

/**
 * The payment providers a deployable may compose (FIX-COM-006 Part 2, P2-D9; ADR-0021 SC-10): a
 * closed set. `unselected` (the default everywhere) composes nothing: no provider port, no webhook
 * route, and every Commerce command that would call a provider keeps refusing with
 * `COMMERCE_PROVIDER_NOT_CONFIGURED`.
 */
export const PAYMENT_PROVIDERS = Object.freeze(['unselected', 'stripe'] as const);
export type PaymentProviderKey = (typeof PAYMENT_PROVIDERS)[number];

/**
 * The `payments` configuration category (ADR-0021 SC-10; plan P2-D9). `PAYMENT_PROVIDER` defaults
 * to `unselected`. The two secrets are sealed variables the owner creates per environment (P2-O2),
 * never manifest values; the publishable key is not a secret (the payment entry in the browser is
 * opened with it) but is still a value the owner sets, never one written here. Every key but the
 * selector is optional here and required by the composing deployable once the provider is `stripe`
 * (`paymentApiSettingsFrom`, `paymentWorkerSettingsFrom`), which name a missing or refused key and
 * never its value. None is a founder, legal or commercial value.
 */
export const paymentsSection = defineSection('payments', {
  PAYMENT_PROVIDER: field
    .enum(PAYMENT_PROVIDERS, {
      description:
        'The payment provider this deployable composes: unselected (no provider, no payments webhook route) or stripe',
      owner: OWNER,
    })
    .withDefault('unselected'),
  PAYMENT_PROVIDER_SECRET: field
    .string({
      description:
        "The provider's server API key of this environment's test-mode account (a secret key sk_test_ or a restricted key rk_test_)",
      owner: OWNER,
    })
    .secret()
    .optional(),
  PAYMENT_WEBHOOK_SECRET: field
    .string({
      description: "The signing secret of this environment's payments webhook endpoint (whsec_)",
      owner: OWNER,
    })
    .secret()
    .optional(),
  PAYMENT_PUBLISHABLE_KEY: field
    .string({
      description:
        "The provider's publishable key (pk_test_) the payment entry is opened with; not a secret",
      owner: OWNER,
    })
    .optional(),
});

export type PaymentsConfig = SectionValues<typeof paymentsSection.fields>;

/**
 * Where a live key may be loaded (ADR-0021 SC-10; OD-W6-09): nowhere. Development and Staging refuse
 * a live key for good; OD-W6-09 extends the refusal to every environment until Wave 11, the vendor
 * confirmations (P2-O4) and counsel allow live money. Allowing Production is a reviewed code change
 * to this list, never configuration. It is a second lock beside `PAYMENT_ENVIRONMENTS`, whose row must
 * take live keys too, and it opens nothing while a case of the port suite is unproven
 * (`liveKeyRefusal`).
 */
export const LIVE_KEY_ENVIRONMENTS: readonly AppEnvironment[] = Object.freeze([]);

/**
 * Why a live key is refused in this environment, or `null` when it may be loaded: only where the list
 * above names the environment and `unproven-cases.json` is empty.
 */
export function liveKeyRefusal(
  appEnv: AppEnvironment,
  environments: readonly AppEnvironment[] = LIVE_KEY_ENVIRONMENTS,
  unproven: readonly UnprovenCase[] = UNPROVEN_PAYMENT_CASES,
): string | null {
  const reasons = [
    ...(environments.includes(appEnv) ? [] : ['test money only: OD-W6-09, ADR-0021 SC-10']),
    ...(unproven.length === 0
      ? []
      : [`${String(unproven.length)} payment cases are unproven: unproven-cases.json`]),
  ];
  return reasons.length === 0 ? null : reasons.join('; ');
}

/** The key shapes Stripe issues; the mode is the second segment. */
const SERVER_KEY = /^(sk|rk)_(test|live)_[A-Za-z0-9]{8,247}$/;
const PUBLISHABLE_KEY = /^pk_(test|live)_[A-Za-z0-9]{8,247}$/;
const WEBHOOK_SECRET = /^whsec_[A-Za-z0-9+/=]{8,249}$/;

export type StripeKeyMode = 'test' | 'live';

/** What `fixora-worker` composes: the server key only (the provider sweep's reads). */
export type PaymentWorkerSettings =
  | { readonly provider: 'unselected' }
  | { readonly provider: 'stripe'; readonly secretKey: SecretValue };

/** What `fixora-api` composes: the server key, the webhook secret and the publishable key. */
export type PaymentApiSettings =
  | { readonly provider: 'unselected' }
  | {
      readonly provider: 'stripe';
      readonly secretKey: SecretValue;
      readonly webhookSecret: SecretValue;
      readonly publishableKey: string;
    };

function finding(code: ConfigFinding['code'], key: string, message: string): ConfigFinding {
  return { code, section: SECTION, key, message, owner: OWNER };
}

function modeOf(pattern: RegExp, value: string): StripeKeyMode | 'malformed' {
  const match = pattern.exec(value);
  if (match === null) return 'malformed';
  return (match[2] ?? match[1]) === 'live' ? 'live' : 'test';
}

/**
 * Checks one key's shape and mode. A key of the wrong shape (for example a secret key pasted where
 * the publishable key goes, which the API would hand to a browser) is refused; a live key is refused
 * while `liveKeyRefusal` has a reason, and a key of the kind the environment does not take is refused, so
 * Production refuses a test key. Findings name the key, never its value or any part of it.
 */
function checkKey(
  findings: ConfigFinding[],
  key: string,
  value: string,
  pattern: RegExp,
  expected: string,
  appEnv: AppEnvironment,
): StripeKeyMode | 'malformed' {
  const mode = modeOf(pattern, value);
  const refusal = mode === 'live' ? liveKeyRefusal(appEnv) : null;
  if (mode === 'malformed') {
    findings.push(finding('CONFIG_INVALID', key, `must be ${expected}`));
  } else if (refusal !== null) {
    findings.push(
      finding('CONFIG_INVALID', key, `is a live-mode key, refused in ${appEnv} (${refusal})`),
    );
  } else if (mode !== PAYMENT_ENVIRONMENTS[appEnv].keys) {
    findings.push(
      finding(
        'CONFIG_INVALID',
        key,
        `is a ${mode}-mode key, refused in ${appEnv} (ADR-0021 SC-10)`,
      ),
    );
  }
  return mode;
}

/** Whether this environment may select a provider at all: Production may not, whatever its keys are. */
function requireAllowed(findings: ConfigFinding[], appEnv: AppEnvironment): void {
  if (PAYMENT_ENVIRONMENTS[appEnv].provider === 'allowed') return;
  findings.push(
    finding(
      'CONFIG_INVALID',
      'PAYMENT_PROVIDER',
      `must stay unselected in ${appEnv} until a reviewed change names the record that approves a provider there and no payment case is unproven (ADR-0021 SC-10)`,
    ),
  );
}

function requireKey<T>(
  findings: ConfigFinding[],
  key: string,
  value: T | undefined,
): T | undefined {
  if (value === undefined) {
    findings.push(finding('CONFIG_MISSING', key, 'is required when PAYMENT_PROVIDER is stripe'));
  }
  return value;
}

function serverKey(
  findings: ConfigFinding[],
  config: PaymentsConfig,
  appEnv: AppEnvironment,
): { readonly key: SecretValue | undefined; readonly mode: StripeKeyMode | 'malformed' } {
  const key = requireKey(findings, 'PAYMENT_PROVIDER_SECRET', config.PAYMENT_PROVIDER_SECRET);
  if (key === undefined) return { key, mode: 'malformed' };
  const mode = checkKey(
    findings,
    'PAYMENT_PROVIDER_SECRET',
    key.reveal(),
    SERVER_KEY,
    'a Stripe secret or restricted key (sk_test_ or rk_test_)',
    appEnv,
  );
  return { key, mode };
}

/**
 * The worker's selection (P2-D10): `unselected` composes nothing; `stripe` needs an environment that may
 * select a provider and the server key, of the kind that environment takes. Every problem is one finding of a thrown `ConfigError`,
 * so the process refuses to start.
 */
export function paymentWorkerSettingsFrom(
  config: PaymentsConfig,
  appEnv: AppEnvironment,
): PaymentWorkerSettings {
  if (config.PAYMENT_PROVIDER !== 'stripe') return Object.freeze({ provider: 'unselected' });
  const findings: ConfigFinding[] = [];
  requireAllowed(findings, appEnv);
  const { key } = serverKey(findings, config, appEnv);
  if (findings.length > 0 || key === undefined) throw new ConfigError(findings);
  return Object.freeze({ provider: 'stripe', secretKey: key });
}

/**
 * The API's selection (P2-D9, P2-D10): with `stripe`, an environment that may select a provider, the server key, the webhook signing secret and
 * the publishable key are required together; each is checked for its shape, a live key is refused
 * outside `LIVE_KEY_ENVIRONMENTS`, and everywhere while `unproven-cases.json` lists a case
 * (`liveKeyRefusal`), and the publishable key's mode must match the server key's.
 */
export function paymentApiSettingsFrom(
  config: PaymentsConfig,
  appEnv: AppEnvironment,
): PaymentApiSettings {
  if (config.PAYMENT_PROVIDER !== 'stripe') return Object.freeze({ provider: 'unselected' });
  const findings: ConfigFinding[] = [];
  requireAllowed(findings, appEnv);
  const server = serverKey(findings, config, appEnv);
  const webhookSecret = requireKey(
    findings,
    'PAYMENT_WEBHOOK_SECRET',
    config.PAYMENT_WEBHOOK_SECRET,
  );
  if (webhookSecret !== undefined && !WEBHOOK_SECRET.test(webhookSecret.reveal())) {
    findings.push(
      finding(
        'CONFIG_INVALID',
        'PAYMENT_WEBHOOK_SECRET',
        'must be a webhook signing secret (whsec_)',
      ),
    );
  }
  const publishableKey = requireKey(
    findings,
    'PAYMENT_PUBLISHABLE_KEY',
    config.PAYMENT_PUBLISHABLE_KEY,
  );
  if (publishableKey !== undefined) {
    const mode = checkKey(
      findings,
      'PAYMENT_PUBLISHABLE_KEY',
      publishableKey,
      PUBLISHABLE_KEY,
      'a Stripe publishable key (pk_test_)',
      appEnv,
    );
    if (mode !== 'malformed' && server.mode !== 'malformed' && mode !== server.mode) {
      findings.push(
        finding(
          'CONFIG_INVALID',
          'PAYMENT_PUBLISHABLE_KEY',
          'must be of the same mode (test or live) as PAYMENT_PROVIDER_SECRET',
        ),
      );
    }
  }
  if (
    findings.length > 0 ||
    server.key === undefined ||
    webhookSecret === undefined ||
    publishableKey === undefined
  ) {
    throw new ConfigError(findings);
  }
  return Object.freeze({
    provider: 'stripe',
    secretKey: server.key,
    webhookSecret,
    publishableKey,
  });
}
