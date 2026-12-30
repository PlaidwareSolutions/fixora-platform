import {
  type AppEnvironment,
  ConfigError,
  type ConfigFinding,
  type SecretValue,
  type SectionValues,
  defineSection,
  field,
} from '@fixora/platform-config';

const OWNER = 'FIX-DIAG-013';
const SECTION = 'labelReading'; // the Railway rules read the literal below

/**
 * The largest photo the provider takes: 10 MB as base64, which is 7,500,000 bytes. A larger one would be
 * refused there and still counted at the ceiling. The memory measurement (plan section 8) covers it.
 */
export const SAFE_MAX_PHOTO_BYTES = 7_500_000;
/** The most reads at once the measurement covers; the API has 1 GiB. More needs a new measurement. */
export const SAFE_MAX_READS_AT_ONCE = 4;

type DayLimitKey =
  | 'LABEL_READING_PERSON_DAILY_LIMIT'
  | 'LABEL_READING_HOME_DAILY_LIMIT'
  | 'LABEL_READING_DAILY_LIMIT'
  | 'LABEL_READING_DAILY_SPEND_LIMIT_MICRO_USD';

/**
 * The day's limits while nobody has decided them (plan D-47): low, for tests, and never used in Production.
 * The spend is one US dollar, about 14 reads at the most one can cost.
 */
export const PLACEHOLDER_DAY_LIMITS: Readonly<Record<DayLimitKey, number>> = Object.freeze({
  LABEL_READING_PERSON_DAILY_LIMIT: 5,
  LABEL_READING_HOME_DAILY_LIMIT: 10,
  LABEL_READING_DAILY_LIMIT: 25,
  LABEL_READING_DAILY_SPEND_LIMIT_MICRO_USD: 1_000_000,
});
const DAY_LIMIT_KEYS = Object.freeze(Object.keys(PLACEHOLDER_DAY_LIMITS) as DayLimitKey[]);

/** Written out per field below: the Railway rules read the section from its source text. */
const UNDECIDED =
  'Nobody has decided it: a low placeholder outside production, required in production';

/**
 * Label reading in `fixora-api` (ADR-0016, amendment of 2026-12-25). **Off unless a provider is named**,
 * and no environment names one. With a provider named, the key and the three values nobody has decided
 * yet (the month's spend limit, OD-W12-08, and the rate limit) are required: the API does not start with
 * half of them. The photo limit and the reads at once are technical values adopted by the lead.
 */
export const labelReadingSection = defineSection('labelReading', {
  LABEL_READING_PROVIDER: field
    .enum(['none', 'anthropic'], {
      description:
        'The off switch of label reading: none (label reading is not available) or anthropic',
      owner: OWNER,
    })
    .withDefault('none'),
  LABEL_READING_PROVIDER_API_KEY: field
    .string({
      description:
        'The provider key used for label reading only; never the diagnosis key. A sealed variable the owner creates, with a spend limit of its own at the provider',
      owner: OWNER,
    })
    .secret()
    .optional(),
  LABEL_READING_MONTHLY_SPEND_LIMIT_MICRO_USD: field
    .integer({
      min: 1,
      description:
        'The month’s spend limit for label reading, in millionths of a US dollar (OD-W12-08). The owner sets it; no default',
      owner: OWNER,
    })
    .optional(),
  LABEL_READING_RATE_LIMIT: field
    .integer({
      min: 1,
      description:
        'Label reads one person may ask for in one window. Nobody has decided it; no default',
      owner: OWNER,
    })
    .optional(),
  LABEL_READING_RATE_WINDOW_MS: field
    .integer({
      min: 1000,
      description: 'The window of LABEL_READING_RATE_LIMIT, in milliseconds. No default',
      owner: OWNER,
    })
    .optional(),
  LABEL_READING_PERSON_DAILY_LIMIT: field
    .integer({
      min: 1,
      description: `Label reads one person may have in a day. ${UNDECIDED}`,
      owner: OWNER,
    })
    .optional(),
  LABEL_READING_HOME_DAILY_LIMIT: field
    .integer({
      min: 1,
      description: `Label reads one home may have in a day. ${UNDECIDED}`,
      owner: OWNER,
    })
    .optional(),
  LABEL_READING_DAILY_LIMIT: field
    .integer({
      min: 1,
      description: `Label reads the whole environment may start in one UTC day. ${UNDECIDED}`,
      owner: OWNER,
    })
    .optional(),
  LABEL_READING_DAILY_SPEND_LIMIT_MICRO_USD: field
    .integer({
      min: 1,
      description: `The spend limit of one UTC day for label reading, in millionths of a US dollar. ${UNDECIDED}`,
      owner: OWNER,
    })
    .optional(),
  LABEL_READING_MAX_PHOTO_BYTES: field
    .integer({
      min: 1,
      max: SAFE_MAX_PHOTO_BYTES,
      description: 'The largest photo, in bytes',
      owner: OWNER,
    })
    .withDefault(5_000_000),
  LABEL_READING_MAX_READS_AT_ONCE: field
    .integer({
      min: 1,
      max: SAFE_MAX_READS_AT_ONCE,
      description: 'Label reads one API process runs at once; each holds its photo in memory',
      owner: OWNER,
    })
    .withDefault(4),
});

export type LabelReadingConfig = SectionValues<typeof labelReadingSection.fields>;

export interface LabelReadingSettings {
  readonly apiKey: SecretValue;
  readonly monthlySpendLimitMicroUsd: number;
  readonly rate: { readonly limit: number; readonly windowMs: number };
  readonly day: {
    readonly readsPerPerson: number;
    readonly readsPerHome: number;
    readonly reads: number;
    readonly spendMicroUsd: number;
    /** At least one of them is a placeholder nobody decided. */
    readonly placeholder: boolean;
  };
  readonly maxPhotoBytes: number;
  readonly maxReadsAtOnce: number;
}

/** OD-W2-09: no customer photo reaches the provider before its signed terms are recorded. */
const PRODUCTION_PROVIDER_TERMS_SIGNED = false;

const REQUIRED = Object.freeze([
  'LABEL_READING_PROVIDER_API_KEY',
  'LABEL_READING_MONTHLY_SPEND_LIMIT_MICRO_USD',
  'LABEL_READING_RATE_LIMIT',
  'LABEL_READING_RATE_WINDOW_MS',
] as const);

/** `undefined` while label reading is off. Half a configuration is refused, naming keys and no value. */
export function labelReadingSettingsFrom(
  config: LabelReadingConfig,
  appEnv: AppEnvironment,
  termsSigned: boolean = PRODUCTION_PROVIDER_TERMS_SIGNED,
): LabelReadingSettings | undefined {
  if (config.LABEL_READING_PROVIDER === 'none') return undefined;
  const findings: ConfigFinding[] = REQUIRED.filter((key) => config[key] === undefined).map(
    (key) => ({
      code: 'CONFIG_MISSING',
      section: SECTION,
      key,
      message: 'is required when LABEL_READING_PROVIDER names a provider',
      owner: OWNER,
    }),
  );
  const undecided = DAY_LIMIT_KEYS.filter((key) => config[key] === undefined);
  if (appEnv === 'production') {
    findings.push(
      ...undecided.map((key) => ({
        code: 'CONFIG_MISSING' as const,
        section: SECTION,
        key,
        message: 'is required in production: its placeholder is for tests only',
        owner: OWNER,
      })),
    );
  }
  if (appEnv === 'production' && !termsSigned) {
    findings.push({
      code: 'CONFIG_INVALID',
      section: SECTION,
      key: 'LABEL_READING_PROVIDER',
      message: 'is refused in production until the signed provider terms are recorded (OD-W2-09)',
      owner: OWNER,
    });
  }
  const {
    LABEL_READING_PROVIDER_API_KEY: apiKey,
    LABEL_READING_MONTHLY_SPEND_LIMIT_MICRO_USD: monthlySpendLimitMicroUsd,
    LABEL_READING_RATE_LIMIT: limit,
    LABEL_READING_RATE_WINDOW_MS: windowMs,
  } = config;
  if (
    findings.length > 0 ||
    apiKey === undefined ||
    monthlySpendLimitMicroUsd === undefined ||
    limit === undefined ||
    windowMs === undefined
  ) {
    throw new ConfigError(findings);
  }
  const day = { ...PLACEHOLDER_DAY_LIMITS };
  for (const key of DAY_LIMIT_KEYS) day[key] = config[key] ?? day[key];
  if (day.LABEL_READING_PERSON_DAILY_LIMIT >= day.LABEL_READING_DAILY_LIMIT) {
    throw new ConfigError([
      {
        code: 'CONFIG_INVALID',
        section: SECTION,
        key: 'LABEL_READING_PERSON_DAILY_LIMIT',
        message:
          'must be below LABEL_READING_DAILY_LIMIT, a placeholder too: one person could use up the day of everybody',
        owner: OWNER,
      },
    ]);
  }
  return Object.freeze({
    apiKey,
    monthlySpendLimitMicroUsd,
    rate: Object.freeze({ limit, windowMs }),
    day: Object.freeze({
      readsPerPerson: day.LABEL_READING_PERSON_DAILY_LIMIT,
      readsPerHome: day.LABEL_READING_HOME_DAILY_LIMIT,
      reads: day.LABEL_READING_DAILY_LIMIT,
      spendMicroUsd: day.LABEL_READING_DAILY_SPEND_LIMIT_MICRO_USD,
      placeholder: undecided.length > 0,
    }),
    maxPhotoBytes: config.LABEL_READING_MAX_PHOTO_BYTES,
    maxReadsAtOnce: config.LABEL_READING_MAX_READS_AT_ONCE,
  });
}

/**
 * The spend limits that one call at its highest cost does not fit into. A read reserves that cost before it
 * is sent, so with such a limit every read would be refused, for good and without a word at the start.
 */
export function spendLimitsBelow(
  settings: LabelReadingSettings,
  callCostCeilingMicroUsd: number,
): ConfigFinding[] {
  const limits = {
    LABEL_READING_DAILY_SPEND_LIMIT_MICRO_USD: settings.day.spendMicroUsd,
    LABEL_READING_MONTHLY_SPEND_LIMIT_MICRO_USD: settings.monthlySpendLimitMicroUsd,
  };
  return Object.entries(limits)
    .filter(([, limit]) => limit < callCostCeilingMicroUsd)
    .map(([key]) => ({
      code: 'CONFIG_INVALID',
      section: SECTION,
      key,
      message: `must cover one call at its highest cost, ${String(callCostCeilingMicroUsd)}: every read would be refused`,
      owner: OWNER,
    }));
}
