import {
  ConfigError,
  type ConfigFinding,
  type SecretValue,
  type SectionValues,
  defineSection,
  field,
} from '@fixora/platform-config';

const OWNER = 'FIX-HO-001';
const SECTION = 'stytch';

/** The identity providers a backend may compose (FIX-HO-001, decision D5): a closed set. */
export const AUTH_PROVIDERS = Object.freeze(['unselected', 'stytch'] as const);

/** The Stytch environments, each its own API host (vendor documentation). */
export const STYTCH_ENVIRONMENTS = Object.freeze(['test', 'live'] as const);

/**
 * The `stytch` configuration category (FIX-HO-001, decisions D5 and D7). `AUTH_PROVIDER` selects
 * the composed provider and defaults to `unselected`, so a process without it keeps answering every
 * credential with `AUTH_PROVIDER_UNAVAILABLE`. The three Stytch keys are optional here and required
 * together when `AUTH_PROVIDER` is `stytch` (`stytchSettingsFrom` refuses the start otherwise); on a
 * hosted environment they are sealed variables the owner creates (OD-HO-001-03), never manifest
 * values. None is a founder, legal or commercial threshold.
 */
export const stytchSection = defineSection('stytch', {
  AUTH_PROVIDER: field
    .enum(AUTH_PROVIDERS, {
      description:
        'The identity provider the API composes: unselected (every credential refused as unavailable) or stytch',
      owner: OWNER,
    })
    .withDefault('unselected'),
  STYTCH_PROJECT_ID: field
    .string({
      description: "The Stytch project id of this environment's project",
      owner: OWNER,
    })
    .optional(),
  STYTCH_SECRET: field
    .string({
      description: "The Stytch project secret of this environment's project",
      owner: OWNER,
    })
    .secret()
    .optional(),
  STYTCH_ENV: field
    .enum(STYTCH_ENVIRONMENTS, {
      description: 'The Stytch environment the project lives in, which picks the API host',
      owner: OWNER,
    })
    .optional(),
});

export type StytchConfig = SectionValues<typeof stytchSection.fields>;

/** The adapter's settings in the vocabulary of the code. */
export interface StytchSettings {
  readonly projectId: string;
  readonly secret: SecretValue;
  readonly environment: (typeof STYTCH_ENVIRONMENTS)[number];
}

/** The keys that must be present together when `AUTH_PROVIDER` is `stytch`. */
const REQUIRED_WITH_STYTCH = Object.freeze(['STYTCH_PROJECT_ID', 'STYTCH_SECRET', 'STYTCH_ENV']);

/**
 * The Stytch settings of a loaded `stytch` section, or `undefined` when no provider is selected.
 * With `AUTH_PROVIDER` `stytch`, every missing Stytch key is one `CONFIG_MISSING` finding of a
 * thrown `ConfigError`, named by key and never by value, so the process refuses to start instead of
 * failing on the first credential. `STYTCH_ENV=test` with `appEnv` `production` is refused the same way.
 */
export function stytchSettingsFrom(
  config: StytchConfig,
  appEnv?: string,
): StytchSettings | undefined {
  if (config.AUTH_PROVIDER !== 'stytch') return undefined;
  const { STYTCH_PROJECT_ID: projectId, STYTCH_SECRET: secret, STYTCH_ENV: environment } = config;
  const present: Readonly<Record<string, boolean>> = {
    STYTCH_PROJECT_ID: projectId !== undefined,
    STYTCH_SECRET: secret !== undefined,
    STYTCH_ENV: environment !== undefined,
  };
  const findings: ConfigFinding[] = REQUIRED_WITH_STYTCH.filter((key) => present[key] !== true).map(
    (key) => ({
      code: 'CONFIG_MISSING',
      section: SECTION,
      key,
      message: 'is required when AUTH_PROVIDER is stytch',
      owner: OWNER,
    }),
  );
  if (projectId === undefined || secret === undefined || environment === undefined) {
    throw new ConfigError(findings);
  }
  // a production process never verifies against the vendor's test environment (review 21)
  if (appEnv === 'production' && environment === 'test') {
    throw new ConfigError([
      {
        code: 'CONFIG_INVALID',
        section: SECTION,
        key: 'STYTCH_ENV',
        message: 'must be live when APP_ENV is production',
        owner: OWNER,
      },
    ]);
  }
  return Object.freeze({ projectId, secret, environment });
}
